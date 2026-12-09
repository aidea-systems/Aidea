/** "14:05": a moment as the time of day, in the tablet's own time zone. */
export const formatTime = (iso: string): string => new Intl.DateTimeFormat('hr-HR', { hour: '2-digit', minute: '2-digit' }).format(new Date(iso))

/** "08.12.2026. 14:05:09": a moment as it stands on a receipt. */
export const formatDateTime = (iso: string): string =>
  new Intl.DateTimeFormat('hr-HR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(
    new Date(iso),
  )

/** "08.12. 14:05": a moment in a list that runs over several days. */
export const formatDayTime = (iso: string): string =>
  new Intl.DateTimeFormat('hr-HR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(iso))
