import type { LucideIcon } from 'lucide-react'

import type { Tone } from './tone'

/** Data shapes and pure rules of a status flow. The component is ReservationStatusFlow.tsx. */

export interface FlowStatus {
  id: string
  label: string
  tone: Tone
  icon?: LucideIcon
}

export interface FlowTransition {
  from: string
  to: string
  /** The action in words: "Check in", "Mark as no-show". */
  label: string
  emphasis?: 'primary' | 'default' | 'destructive'
}

export interface FlowHistoryEntry {
  id: string
  statusId: string
  at: Date
  by: string
  note?: string
}

export function allowedTransitions(
  transitions: FlowTransition[],
  currentId: string,
  canTransition?: (transition: FlowTransition) => boolean,
): FlowTransition[] {
  return transitions.filter((transition) => transition.from === currentId && (canTransition?.(transition) ?? true))
}
