import { describe, expect, it } from 'vitest'

import { addArticle, canPay, emptyTicket, lineTotal, MAX_QUANTITY, pieceCount, removeLine, setQuantity, ticketTotal, toSaleLines } from './ticket'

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
