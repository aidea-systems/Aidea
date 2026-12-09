import type { KpiChange } from '@/design/patterns'

import { formatChange } from './numbers'

/**
 * How a figure's movement is worded on a KpiCard. One place for the group layer
 * and every module, so "+4.2%" and "+0.4 pts" always mean the same thing.
 */

export const ratio = (part: number, whole: number): number | null => (whole > 0 ? part / whole : null)

/** A difference between two shares, in percentage points: "+0.4 pts". */
export const points = (difference: number) => `${difference > 0 ? '+' : ''}${(difference * 100).toFixed(1)} pts`

const direction = (difference: number): KpiChange['direction'] => (Math.abs(difference) < 0.0005 ? 'flat' : difference > 0 ? 'up' : 'down')

const sentiment = (difference: number, goodWhen: 'up' | 'down'): KpiChange['sentiment'] => {
  const way = direction(difference)
  return way === 'flat' ? 'neutral' : way === goodWhen ? 'good' : 'bad'
}

/** Change of an amount on the comparison period, as a ratio. Pass `goodWhen: 'down'` for a cost. */
export function amountChange(current: number, previous: number, comparison: string, goodWhen: 'up' | 'down' = 'up'): KpiChange | undefined {
  const change = ratio(current - previous, previous)
  if (change === null) return undefined
  return { label: formatChange(change), direction: direction(change), sentiment: sentiment(change, goodWhen), comparison }
}

/** Change of a share on the comparison period, in points. A rising cost share is bad news; pass `goodWhen: 'up'` for a margin. */
export function shareChange(current: number | null, previous: number | null, comparison: string, goodWhen: 'up' | 'down' = 'down'): KpiChange | undefined {
  if (current === null || previous === null) return undefined
  const difference = current - previous
  return { label: points(difference), direction: direction(difference), sentiment: sentiment(difference, goodWhen), comparison }
}
