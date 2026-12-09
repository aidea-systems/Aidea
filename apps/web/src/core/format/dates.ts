import { addDays, endOfWeek, startOfWeek } from 'date-fns'

export { DATE_FORMAT, TIME_FORMAT, formatDate, formatDateTime, formatDayMonth, formatTime } from '@/design/lib/dates'
export { formatAge } from '@/design/lib/age'

/* Week starts on Monday (CLAUDE.md hard rules). */
const WEEK = { weekStartsOn: 1 } as const

export const weekStart = (date: Date) => startOfWeek(date, WEEK)
export const weekEnd = (date: Date) => endOfWeek(date, WEEK)
export const weekDays = (date: Date) => Array.from({ length: 7 }, (_, index) => addDays(weekStart(date), index))
