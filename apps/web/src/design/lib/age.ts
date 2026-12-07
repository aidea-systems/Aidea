/** "just now", "12 min ago", "3 h ago", "2 d ago". Short on purpose: it sits inside chips and lists. */
export function formatAge(from: Date, now: Date): string {
  const minutes = Math.max(0, Math.round((now.getTime() - from.getTime()) / 60_000))
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours} h ago`
  const days = Math.round(hours / 24)
  return `${days} d ago`
}

export function minutesBetween(from: Date, now: Date): number {
  return Math.max(0, (now.getTime() - from.getTime()) / 60_000)
}
