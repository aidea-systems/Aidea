/** Data shapes and pure maths of the quadrant chart. The component is QuadrantChart.tsx. */

export interface QuadrantPoint {
  id: string
  label: string
  x: number
  y: number
}

export type QuadrantKey = 'topRight' | 'topLeft' | 'bottomRight' | 'bottomLeft'

export type QuadrantLabels = Record<QuadrantKey, string>

export function median(values: number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle]
}

export function quadrantOf(point: QuadrantPoint, xSplit: number, ySplit: number): QuadrantKey {
  const right = point.x >= xSplit
  const top = point.y >= ySplit
  return top ? (right ? 'topRight' : 'topLeft') : right ? 'bottomRight' : 'bottomLeft'
}
