import { useCallback, useEffect, useRef } from 'react'
import { useNavigate } from 'react-router'
import { toast } from 'sonner'

import { arrivalsSince, newsKeysOf, type NotificationEntry } from './news'
import { chime, isSoundOn } from './sound'

/** The page's own title, which the count stands in front of: "(2) AIDEA HoReCa". */
const PAGE_TITLE = document.title

/** How often something urgent sounds again while nobody has opened the bell. */
const URGENT_EVERY_MS = 20_000

/** More arrivals than this at once are counted in one notice, not shown one by one. */
const NOTICES_AT_ONCE = 3

/**
 * Tells the reader what arrived on the bell since the last look: the count
 * in the tab's title, a short sound and a small notice per arrival.
 * Something urgent sounds again every twenty seconds until the bell is
 * opened or its line is gone. Nothing is announced at the first look, nor
 * while the lines are still being read.
 *
 * Returns what the bell calls when it is opened: the urgent sound stops.
 */
export function useAnnouncements(entries: readonly NotificationEntry[], ready: boolean): () => void {
  const navigate = useNavigate()
  const seen = useRef<Set<string> | null>(null)
  const ringing = useRef(new Set<string>())
  const latest = useRef(entries)

  const count = ready ? entries.length : 0
  useEffect(() => {
    document.title = count > 0 ? `(${count}) ${PAGE_TITLE}` : PAGE_TITLE
    return () => {
      document.title = PAGE_TITLE
    }
  }, [count])

  // The lines are worked out anew at every render, so this runs at every render; it announces by key, so a line is announced once.
  useEffect(() => {
    latest.current = entries
    if (!ready) {
      seen.current = null
      ringing.current.clear()
      return
    }
    const arrivals = arrivalsSince(seen.current, entries)
    seen.current = newsKeysOf(entries)
    if (arrivals.length === 0) return

    for (const entry of arrivals) if (entry.urgent) ringing.current.add(entry.id)
    if (isSoundOn()) chime(arrivals.some((entry) => entry.urgent) ? 'urgent' : 'new')
    for (const entry of arrivals.slice(0, NOTICES_AT_ONCE)) {
      toast(entry.notice, {
        description: entry.location,
        duration: entry.urgent ? 15_000 : 6_000,
        action: { label: 'Open', onClick: () => void navigate(entry.href) },
      })
    }
    if (arrivals.length > NOTICES_AT_ONCE) toast(`${arrivals.length - NOTICES_AT_ONCE} more on the bell`)
  })

  useEffect(() => {
    const timer = window.setInterval(() => {
      const still = latest.current.filter((entry) => entry.urgent && ringing.current.has(entry.id))
      ringing.current = new Set(still.map((entry) => entry.id))
      if (still.length > 0 && isSoundOn()) chime('urgent')
    }, URGENT_EVERY_MS)
    return () => window.clearInterval(timer)
  }, [])

  return useCallback(() => ringing.current.clear(), [])
}
