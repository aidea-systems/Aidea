/**
 * The ticket: what is being rung up before it is paid. Pure functions over a
 * plain value, so the rules can be tested without a screen.
 *
 * Amounts are whole minor units (cents). The total here is for the screen
 * only: the server reads the prices itself and what it returns is the receipt.
 */

/** The most pieces one line may carry. The server has the same limit. */
export const MAX_QUANTITY = 9999

export interface TicketArticle {
  id: string
  name: string
  /** For one piece, tax included, in minor units. */
  unitPrice: number
}

export interface TicketLine extends TicketArticle {
  quantity: number
}

export interface Ticket {
  /**
   * The id this sale is sent to the server with. It stays the same until the
   * server has answered, so that a sale sent twice after a dropped connection
   * is still one receipt.
   */
  clientRequestId: string
  lines: TicketLine[]
}

export const emptyTicket = (clientRequestId: string): Ticket => ({ clientRequestId, lines: [] })

/** One more of an article: a new line, or one more piece on the line it already has. */
export function addArticle(ticket: Ticket, article: TicketArticle): Ticket {
  const existing = ticket.lines.find((line) => line.id === article.id)
  if (!existing) return { ...ticket, lines: [...ticket.lines, { ...article, quantity: 1 }] }
  return setQuantity(ticket, article.id, existing.quantity + 1)
}

/** Sets a line's quantity. Zero or less removes the line; more than the limit stays at the limit. */
export function setQuantity(ticket: Ticket, articleId: string, quantity: number): Ticket {
  if (quantity <= 0) return removeLine(ticket, articleId)
  const next = Math.min(Math.trunc(quantity), MAX_QUANTITY)
  return { ...ticket, lines: ticket.lines.map((line) => (line.id === articleId ? { ...line, quantity: next } : line)) }
}

export const removeLine = (ticket: Ticket, articleId: string): Ticket => ({
  ...ticket,
  lines: ticket.lines.filter((line) => line.id !== articleId),
})

export const lineTotal = (line: TicketLine): number => line.unitPrice * line.quantity

export const ticketTotal = (ticket: Ticket): number => ticket.lines.reduce((sum, line) => sum + lineTotal(line), 0)

export const pieceCount = (ticket: Ticket): number => ticket.lines.reduce((sum, line) => sum + line.quantity, 0)

/**
 * Can this ticket be paid? Not when it is empty, and not when it adds up to
 * nothing: the server refuses a receipt for zero.
 */
export const canPay = (ticket: Ticket): boolean => ticket.lines.length > 0 && ticketTotal(ticket) > 0

/** What the server is sent: articles and quantities. Never a price or a total. */
export const toSaleLines = (ticket: Ticket): { articleId: string; quantity: number }[] =>
  ticket.lines.map((line) => ({ articleId: line.id, quantity: line.quantity }))
