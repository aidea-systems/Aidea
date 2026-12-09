/* English interface text, EUR (CLAUDE.md hard rules). en-IE writes €1,234.50. */
const LOCALE = 'en-IE'

// signDisplay 'negative': a settled balance that rounds to zero reads €0.00, never -€0.00.
const money = new Intl.NumberFormat(LOCALE, { style: 'currency', currency: 'EUR', signDisplay: 'negative' })
const moneyWhole = new Intl.NumberFormat(LOCALE, { style: 'currency', currency: 'EUR', maximumFractionDigits: 0, signDisplay: 'negative' })
const number = new Intl.NumberFormat(LOCALE)

/** €1,234.50. Pass `whole` for headline figures: €1,235. */
export function formatMoney(amount: number, options: { whole?: boolean } = {}): string {
  return (options.whole ? moneyWhole : money).format(amount)
}

export function formatNumber(value: number, fractionDigits = 0): string {
  return fractionDigits === 0
    ? number.format(Math.round(value))
    : new Intl.NumberFormat(LOCALE, { minimumFractionDigits: fractionDigits, maximumFractionDigits: fractionDigits }).format(value)
}

/** 0.742 becomes "74%". */
export function formatPercent(ratio: number, fractionDigits = 0): string {
  return `${(ratio * 100).toFixed(fractionDigits)}%`
}

/** A change with its sign: 0.042 becomes "+4.2%". */
export function formatChange(ratio: number, fractionDigits = 1): string {
  const value = (ratio * 100).toFixed(fractionDigits)
  return `${ratio > 0 ? '+' : ''}${value}%`
}
