import { useQueries } from '@tanstack/react-query'
import { useMemo } from 'react'

import { unitHref, useAccess } from '@/core/access'
import { isUnitNode, useOrg } from '@/core/context'
import type { NotificationEntry } from '@/core/notifications/news'
import { usePacks } from '@/core/packs'
import { listHandovers, listTasks } from '@/data/repositories'

import { gatherNotifications, type NotificationVenue } from './notifications'
import { useOpenExceptions } from './openExceptions'

/** How often the bell looks, also while the tab is not the one in front. */
const REFRESH_MS = 10_000
/** The exceptions are found across every venue each time they are read, so the bell asks for them less often. */
const EXCEPTIONS_REFRESH_MS = 60_000

export interface Notifications {
  /** `loading` until everything was read once; `error` when something could not be read at all. */
  status: 'loading' | 'error' | 'ready'
  entries: NotificationEntry[]
  retry: () => void
}

/**
 * What the bell lists for the signed-in user (`./notifications`), read
 * from every venue whose Tasks screen they have, and from the exceptions
 * for whoever may read those.
 *
 * It reads what the Tasks screen reads, under the same names, so the two
 * share what was read; and it goes on reading every ten seconds wherever
 * the reader is in the app. A check that fails once keeps the lines it had.
 */
export function useNotifications(): Notifications {
  const org = useOrg()
  const access = useAccess()
  const packs = usePacks()

  const venues = useMemo(
    () =>
      org.nodes
        .filter(isUnitNode)
        .filter((node) => access.canOpenUnitPath(node.id, 'tasks'))
        .map((node): NotificationVenue & { handsOut: boolean } => {
          const placeWord = packs[node.industry].modules.maintenance?.roomLink?.label
          return {
            id: node.id,
            name: node.name,
            ...(placeWord ? { placeWord } : {}),
            tasksHref: unitHref(node.id, 'tasks'),
            handsOut: access.can('create', { type: 'module', module: 'tasks' }, node.id),
          }
        }),
    [org, access, packs],
  )
  const handingOut = venues.filter((venue) => venue.handsOut)
  const polled = { refetchInterval: REFRESH_MS, refetchIntervalInBackground: true }

  const mine = useQueries({
    queries: venues.map((venue) => ({ queryKey: ['unit', venue.id, 'tasks', false], queryFn: () => listTasks(venue.id, { all: false }), ...polled })),
  })
  const all = useQueries({
    queries: handingOut.map((venue) => ({ queryKey: ['unit', venue.id, 'tasks', true], queryFn: () => listTasks(venue.id, { all: true }), ...polled })),
  })
  const handovers = useQueries({
    queries: venues.map((venue) => ({ queryKey: ['unit', venue.id, 'handovers'], queryFn: () => listHandovers(venue.id), ...polled })),
  })
  const exceptions = useOpenExceptions(access.canOpenGroup('exceptions'), EXCEPTIONS_REFRESH_MS)

  const reads = [...mine, ...all, ...handovers]
  const failed = reads.some((read) => read.isLoadingError) || (exceptions.status === 'error' && exceptions.entries.length === 0)
  const loading = reads.some((read) => read.isPending) || exceptions.status === 'loading'

  const entries = gatherNotifications({
    me: access.persona.id,
    // The moment of the newest read: what "half an hour ago" is counted from.
    now: new Date(Math.max(0, ...reads.map((read) => read.dataUpdatedAt))),
    venues: venues.map((venue, index) => {
      const own = mine[index]?.data?.tasks
      const every = all[handingOut.indexOf(venue)]?.data?.tasks
      const notes = handovers[index]?.data
      return { venue, ...(own ? { mine: own } : {}), ...(every ? { all: every } : {}), ...(notes ? { handovers: notes } : {}) }
    }),
    exceptions: exceptions.entries,
    venueName: (unitId) => org.byId.get(unitId)?.name ?? 'Unknown unit',
  })

  return {
    status: failed ? 'error' : loading ? 'loading' : 'ready',
    entries,
    retry: () => {
      for (const read of reads) if (read.isError) void read.refetch()
      if (exceptions.status === 'error') exceptions.retry()
    },
  }
}
