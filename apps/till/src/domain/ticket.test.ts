import { describe, expect, it } from 'vitest'

import {
  addArticle,
  canPay,
  emptyTicket,
  lineTotal,
  MAX_QUANTITY,
  pieceCount,
  removeLine,
  setQuantity,
  ticketFromReceiptLines,
  ticketTotal,
  toSaleLines,
} from './ticket'

const espresso = { id: 'a1', name: 'Espresso', unitPrice: 180 }
const beer = { id: 'a2', name: 'Pivo', unitPrice: 380 }
const water = { id: 'a3', name: 'Čaša vode', unitPrice: 0 }

describe('the ticket', () => {
  it('starts empty and keeps the id it was given', () => {
    const ticket = emptyTicket('req-1')
    expect(ticket).toEqual({ clientRequestId: 'req-1', lines: [] })
    expect(ticketTotal(ticket)).toBe(0)
    expect(canPay(ticket)).toBe(false)
  })

  it('adds a line for a new article and a piece for one it already has', () => {
    let ticket = emptyTicket('req-1')
    ticket = addArticle(ticket, espresso)
    ticket = addArticle(ticket, beer)
    ticket = addArticle(ticket, espresso)

    expect(ticket.lines).toEqual([
      { ...espresso, quantity: 2 },
      { ...beer, quantity: 1 },
    ])
    expect(ticket.lines.map(lineTotal)).toEqual([360, 380])
    expect(ticketTotal(ticket)).toBe(740)
    expect(pieceCount(ticket)).toBe(3)
    // Whatever is added, the request id does not change.
    expect(ticket.clientRequestId).toBe('req-1')
  })

  it('changes a quantity, removes the line at zero, and stops at the limit', () => {
    let ticket = addArticle(addArticle(emptyTicket('r'), espresso), beer)

    ticket = setQuantity(ticket, espresso.id, 5)
    expect(ticket.lines[0]?.quantity).toBe(5)

    ticket = setQuantity(ticket, espresso.id, MAX_QUANTITY + 50)
    expect(ticket.lines[0]?.quantity).toBe(MAX_QUANTITY)

    ticket = setQuantity(ticket, espresso.id, 0)
    expect(ticket.lines.map((line) => line.id)).toEqual([beer.id])

    ticket = setQuantity(ticket, beer.id, -3)
    expect(ticket.lines).toEqual([])
  })

  it('does not go past the limit by tapping an article again', () => {
    let ticket = setQuantity(addArticle(emptyTicket('r'), espresso), espresso.id, MAX_QUANTITY)
    ticket = addArticle(ticket, espresso)
    expect(ticket.lines[0]?.quantity).toBe(MAX_QUANTITY)
  })

  it('removes a line and leaves the others alone', () => {
    const ticket = removeLine(addArticle(addArticle(emptyTicket('r'), espresso), beer), espresso.id)
    expect(ticket.lines).toEqual([{ ...beer, quantity: 1 }])
    expect(removeLine(ticket, 'not-there')).toEqual(ticket)
  })

  it('never changes the ticket it was given', () => {
    const before = addArticle(emptyTicket('r'), espresso)
    const snapshot = structuredClone(before)
    addArticle(before, espresso)
    setQuantity(before, espresso.id, 9)
    removeLine(before, espresso.id)
    expect(before).toEqual(snapshot)
  })

  it('can be paid only when it adds up to something', () => {
    const free = addArticle(emptyTicket('r'), water)
    expect(canPay(free)).toBe(false)
    expect(canPay(addArticle(free, espresso))).toBe(true)
  })

  it('sends the server articles and quantities, and no amounts', () => {
    const ticket = setQuantity(addArticle(addArticle(emptyTicket('r'), espresso), beer), beer.id, 3)
    expect(toSaleLines(ticket)).toEqual([
      { articleId: 'a1', quantity: 1 },
      { articleId: 'a2', quantity: 3 },
    ])
  })
})

describe('ringing a receipt up again', () => {
  const sold = (articleId: string, articleName: string, quantity: number) => ({ articleId, articleName, quantity })

  it('puts the receipt\'s articles and quantities on a new ticket', () => {
    const { ticket, leftOut } = ticketFromReceiptLines('req-2', [sold('a1', 'Espresso', 2), sold('a2', 'Pivo', 1)], [espresso, beer, water])

    expect(ticket.clientRequestId).toBe('req-2')
    expect(toSaleLines(ticket)).toEqual([
      { articleId: 'a1', quantity: 2 },
      { articleId: 'a2', quantity: 1 },
    ])
    expect(leftOut).toEqual([])
  })

  it('takes today\'s name and price, not the receipt\'s', () => {
    const dearer = { id: 'a1', name: 'Espresso (veliki)', unitPrice: 200 }
    const { ticket } = ticketFromReceiptLines('req-2', [sold('a1', 'Espresso', 2)], [dearer])

    expect(ticket.lines).toEqual([{ id: 'a1', name: 'Espresso (veliki)', unitPrice: 200, quantity: 2 }])
    expect(ticketTotal(ticket)).toBe(400)
  })

  it('leaves out an article that is no longer on sale, and names it once', () => {
    const { ticket, leftOut } = ticketFromReceiptLines(
      'req-2',
      [sold('a1', 'Espresso', 1), sold('gone', 'Sendvič', 1), sold('gone', 'Sendvič', 2)],
      [espresso],
    )

    expect(toSaleLines(ticket)).toEqual([{ articleId: 'a1', quantity: 1 }])
    expect(leftOut).toEqual(['Sendvič'])
  })

  it('leaves out a line that is no article at all, a hotel bill\'s room night', () => {
    const { ticket, leftOut } = ticketFromReceiptLines('req-5', [{ articleId: null, articleName: 'Noćenje', quantity: 2 }, sold('a1', 'Espresso', 1)], [espresso])
    expect(ticket.lines.map((line) => [line.id, line.quantity])).toEqual([['a1', 1]])
    expect(leftOut).toEqual(['Noćenje'])
  })

  it('gives an empty ticket when nothing on the receipt is on sale', () => {
    const { ticket, leftOut } = ticketFromReceiptLines('req-2', [sold('gone', 'Sendvič', 1)], [espresso])
    expect(ticket.lines).toEqual([])
    expect(canPay(ticket)).toBe(false)
    expect(leftOut).toEqual(['Sendvič'])
  })

  it('adds up an article that stands on two lines, up to the limit', () => {
    const twice = ticketFromReceiptLines('req-2', [sold('a1', 'Espresso', 2), sold('a1', 'Espresso', 3)], [espresso])
    expect(toSaleLines(twice.ticket)).toEqual([{ articleId: 'a1', quantity: 5 }])

    const many = ticketFromReceiptLines('req-2', [sold('a1', 'Espresso', MAX_QUANTITY), sold('a1', 'Espresso', 5)], [espresso])
    expect(toSaleLines(many.ticket)).toEqual([{ articleId: 'a1', quantity: MAX_QUANTITY }])
  })

  it('skips the lines of a cancellation, which sold less than nothing', () => {
    const { ticket, leftOut } = ticketFromReceiptLines('req-2', [sold('a1', 'Espresso', -2), sold('a2', 'Pivo', 0)], [espresso, beer])
    expect(ticket.lines).toEqual([])
    expect(leftOut).toEqual([])
  })
})
