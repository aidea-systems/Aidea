import { formatMoney, formatNumber, formatPercent } from '@/core/format'

/** How the module screens write quantities and amounts. Amounts and dates themselves come from core/format. */

export const NO_VALUE = '—'

/** Headline amounts: €1,235. */
export const wholeMoney = (amount: number) => formatMoney(amount, { whole: true })

/** "12.5 kg", "48 pcs": pieces are whole, everything else keeps what it needs. */
export function quantity(value: number, unit: string): string {
  const digits = unit === 'pcs' || Number.isInteger(value) ? 0 : Math.abs(value) < 10 ? 2 : 1
  return `${formatNumber(value, digits)} ${unit}`.trim()
}

/** A quantity with its sign: "+6 pcs", "-1.25 L". */
export const signedQuantity = (value: number, unit: string) => `${value > 0 ? '+' : ''}${quantity(value, unit)}`

/** An amount with its sign: "+€12.40", "-€3.10". */
export const signedMoney = (amount: number) => `${amount > 0 ? '+' : amount < 0 ? '-' : ''}${formatMoney(Math.abs(amount))}`

export const percentOrDash = (ratio: number | null | undefined, fractionDigits = 0) => (ratio === null || ratio === undefined ? NO_VALUE : formatPercent(ratio, fractionDigits))

/** "a-b" becomes "A b": status words of the sample data, as a label. */
export const wordsOf = (value: string) => {
  const text = value.replace(/-/g, ' ')
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/** "1 item", "3 items". */
export const countOf = (count: number, one: string, many = `${one}s`) => `${formatNumber(count)} ${count === 1 ? one : many}`
