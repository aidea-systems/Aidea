import type { ExceptionSeverity } from '@/design/patterns'

/**
 * One line of the bell. A line is worked out from what the server holds
 * each time it is read and is stored nowhere: it leaves when the thing it
 * stands for is dealt with.
 */
export interface NotificationEntry {
  id: string
  severity: ExceptionSeverity
  /** One sentence. */
  sentence: string
  /** Where it is: "Room 204 · Hotel Dunav". */
  location: string
  at: Date
  href: string
  /**
   * What the line announces when it appears: one key per thing it stands
   * for, so a line that counts several things announces each new one.
   * Empty for a line that is listed and never announced, such as work the
   * reader added themselves.
   */
  news: readonly string[]
  /** What the small notice says when it is announced: "New: Extra towels · Room 204". */
  notice: string
  /** Sounds again until the bell is opened or the line is gone. */
  urgent?: boolean
}

/** Everything the lines announce, as one set. */
export const newsKeysOf = (entries: readonly NotificationEntry[]): Set<string> => new Set(entries.flatMap((entry) => entry.news))

/**
 * The lines that announce something that was not there at the last look.
 * `seen` is what the last look held; `null` is the first look, at which
 * nothing is new: what waits when the page opens is listed, not announced.
 */
export function arrivalsSince(seen: ReadonlySet<string> | null, entries: readonly NotificationEntry[]): NotificationEntry[] {
  if (seen === null) return []
  return entries.filter((entry) => entry.news.some((key) => !seen.has(key)))
}
