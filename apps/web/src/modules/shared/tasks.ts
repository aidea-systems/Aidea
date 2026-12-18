import type { Tone } from '@/design/patterns'
import type { TaskView } from '@/data/repositories'

import { wordsOf } from './format'

/**
 * The words and small rules that every screen showing a task shares: Tasks,
 * Maintenance (a fault is a task) and the drawer both open
 * (`./TaskDrawer`).
 */

export const TASK_STATUS: Record<TaskView['status'], { label: string; tone: Tone }> = {
  open: { label: 'Open', tone: 'warn' },
  'in-progress': { label: 'In progress', tone: 'accent' },
  done: { label: 'Done', tone: 'good' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
}
export const TASK_PRIORITY: Record<TaskView['priority'], { label: string; rank: number }> = {
  urgent: { label: 'Urgent', rank: 0 },
  high: { label: 'High', rank: 1 },
  normal: { label: 'Normal', rank: 2 },
  low: { label: 'Low', rank: 3 },
}
export const isTaskToDo = (task: TaskView) => task.status === 'open' || task.status === 'in-progress'

/** Where a task comes from, in a word; nothing for one someone simply added. */
export const taskSourceWord = (source: string): string | undefined => (source === 'manual' ? undefined : source === 'maintenance' ? 'fault' : wordsOf(source).toLowerCase())

/** The place a task is for, in the application's own word for it: "Room 204". */
export type TaskPlace = { label: string; path?: string }

/** "Housekeeping · Room 204 · guest request": where a task goes, what it is for, and where it comes from. */
export const taskWhere = (task: TaskView, place: TaskPlace | undefined) =>
  [task.department, place && task.room ? `${place.label} ${task.room.number}` : undefined, taskSourceWord(task.source)].filter(Boolean).join(' · ')

/** What the two screens call the same things. */
export type TaskWords = { noun: string; start: string }
export const TASK_WORDS: TaskWords = { noun: 'Task', start: 'Start' }
