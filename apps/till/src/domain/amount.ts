/**
 * Money on the till's screens. Amounts are whole minor units (cents)
 * everywhere; nothing here ever holds a fraction.
 */

/** The most cash a float or a count may state. The server has the same limit. */
export const MAX_CASH = 100_000_000_000

/**
 * A keypad for cash works like the one on a card terminal: every digit pushes
 * the amount one place to the left, so 5, 0, 0, 0 is 50.00. This appends one
 * digit to an amount in cents and refuses to go past the limit.
 */
export function appendDigit(amount: number, digit: number): number {
  if (!Number.isInteger(digit) || digit < 0 || digit > 9) return amount
  const next = amount * 10 + digit
  return next > MAX_CASH ? amount : next
}

/** Two zeros at once: 5, 00 is 5.00. */
export const appendDoubleZero = (amount: number): number => appendDigit(appendDigit(amount, 0), 0)

/** Takes the last digit back. */
export const removeDigit = (amount: number): number => Math.trunc(amount / 10)

/** "12,50 €": an amount in minor units, written the way it is on a Croatian receipt. */
export function formatMoney(amount: number, currency: string): string {
  return new Intl.NumberFormat('hr-HR', { style: 'currency', currency }).format(amount / 100)
}

/** "+20,00 €" or "−20,00 €": an amount that says which way it went. Zero has no sign. */
export function formatSignedMoney(amount: number, currency: string): string {
  return new Intl.NumberFormat('hr-HR', { style: 'currency', currency, signDisplay: 'exceptZero' }).format(amount / 100)
}

/** "2", or "−2" on a cancellation: a number of pieces, with the same minus sign the amounts beside it have. */
export const formatQuantity = (quantity: number): string => new Intl.NumberFormat('hr-HR').format(quantity)

/** "25 %", "13 %", "0,5 %": a rate in basis points. */
export function formatRate(basisPoints: number): string {
  return `${new Intl.NumberFormat('hr-HR', { maximumFractionDigits: 2 }).format(basisPoints / 100)} %`
}
