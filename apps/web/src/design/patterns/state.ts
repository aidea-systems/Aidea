import type { LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'

/** Every data-bearing pattern can render these four states (spec 4.4, acceptance 7). */
export type AsyncStatus = 'loading' | 'empty' | 'error' | 'ready'

export interface EmptyContent {
  title?: string
  description?: string
  action?: ReactNode
  icon?: LucideIcon
}

export interface ErrorContent {
  title?: string
  message?: string
  onRetry?: () => void
}

export interface AsyncStateProps {
  /** Omit to let the pattern decide: "empty" when it has no data, otherwise "ready". */
  status?: AsyncStatus
  empty?: EmptyContent
  error?: ErrorContent
}

export function resolveStatus(status: AsyncStatus | undefined, isEmpty: boolean): AsyncStatus {
  if (status === 'loading' || status === 'error' || status === 'empty') return status
  return isEmpty ? 'empty' : 'ready'
}
