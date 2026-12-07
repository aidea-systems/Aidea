/** Data shapes and pure rules of a checklist run. The component is ChecklistRun.tsx. */

export interface ChecklistItem {
  id: string
  label: string
  hint?: string
  /** Items with the same section are listed under one heading. */
  section?: string
  /** "check" is a tick. "number" asks for a measured or counted value. */
  kind?: 'check' | 'number'
  /** Unit shown after a number: "°C", "pcs", "kg". */
  unit?: string
  /** A number outside this range is flagged. Either bound may be omitted. */
  expected?: { min?: number; max?: number }
  /** Defaults to true. Optional steps do not block completion. */
  required?: boolean
}

export interface ChecklistAnswer {
  done?: boolean
  value?: number | null
}

export type ChecklistAnswers = Record<string, ChecklistAnswer>

export function isChecklistItemDone(item: ChecklistItem, answer: ChecklistAnswer | undefined): boolean {
  if ((item.kind ?? 'check') === 'number') return typeof answer?.value === 'number' && Number.isFinite(answer.value)
  return answer?.done === true
}

export function isOutOfRange(item: ChecklistItem, answer: ChecklistAnswer | undefined): boolean {
  if (!item.expected || typeof answer?.value !== 'number') return false
  const { min, max } = item.expected
  return (min !== undefined && answer.value < min) || (max !== undefined && answer.value > max)
}
