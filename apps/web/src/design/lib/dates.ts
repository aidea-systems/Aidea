import { format } from 'date-fns'

/** Day-month-year everywhere (CLAUDE.md hard rule). core/format re-exports these. */
export const DATE_FORMAT = 'd MMM yyyy'
export const TIME_FORMAT = 'HH:mm'

export const formatDate = (date: Date) => format(date, DATE_FORMAT)
export const formatTime = (date: Date) => format(date, TIME_FORMAT)
export const formatDateTime = (date: Date) => `${formatDate(date)}, ${formatTime(date)}`
export const formatDayMonth = (date: Date) => format(date, 'd MMM')
