import type { FloorStatus, Tone } from '@/design/patterns'
import type { TableStatusView } from '@/data/repositories'

/**
 * The statuses of a table (Restaurant PRD 7), with the original's words and
 * tones. The original has two more, "Reserved" and "Needs reset"; nothing
 * records a reservation or a reset here, so a table is free or occupied.
 */
export const TABLE_STATUS: Record<TableStatusView, { label: string; tone: Tone }> = {
  free: { label: 'Free', tone: 'good' },
  occupied: { label: 'Occupied', tone: 'neutral' },
}

export const TABLE_STATUSES: FloorStatus[] = (Object.keys(TABLE_STATUS) as TableStatusView[]).map((id) => ({ id, ...TABLE_STATUS[id] }))
