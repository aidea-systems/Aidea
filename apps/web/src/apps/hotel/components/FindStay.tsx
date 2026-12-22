import { useInfiniteQuery } from '@tanstack/react-query'
import { Search } from 'lucide-react'
import { useEffect, useId, useState } from 'react'

import { formatDate, formatDayMonth } from '@/core/format'
import { ErrorState, SkeletonRows, StatusChip } from '@/design/patterns'
import { Button } from '@/design/ui/button'
import { Input } from '@/design/ui/input'
import { STAY_SEARCH_MIN_LENGTH, findHotelStays } from '@/data/repositories'
import { useUnit } from '@/modules/shared'

import { RESERVATION_STATUS } from '../lib/labels'

/** How long after the last key the search is sent: not once per letter. */
const SETTLE_MS = 300

/**
 * "Find a stay": any reservation of the property by the guest's name, its
 * number or its room, whatever its dates or status. Not in the original,
 * whose lists hold a few weeks and are searched as they stand: a guest who
 * phones about last October's invoice is in none of them (decided with the
 * user).
 *
 * The search is the server's, a page at a time. What it finds is a guest's
 * name, so nothing of it is kept once the box is cleared or left.
 */
export function FindStay({ onOpen }: { onOpen: (reservationId: string) => void }) {
  const { unitId } = useUnit()
  const inputId = useId()
  const [typed, setTyped] = useState('')
  const [search, setSearch] = useState('')

  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(typed.trim()), SETTLE_MS)
    return () => window.clearTimeout(timer)
  }, [typed])

  const asked = search.length >= STAY_SEARCH_MIN_LENGTH
  const found = useInfiniteQuery({
    queryKey: ['unit', unitId, 'stay-search', search],
    queryFn: ({ pageParam }) => findHotelStays(unitId, search, pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next,
    enabled: asked,
    gcTime: 0,
  })
  const stays = found.data?.pages.flatMap((page) => page.stays) ?? []
  const settling = typed.trim() !== search

  return (
    <section data-slot="find-stay" aria-label="Find a stay" className="rounded-lg border border-border bg-surface">
      <div className="flex flex-wrap items-center gap-3 p-3">
        <label htmlFor={inputId} className="text-sm font-medium text-foreground">
          Find a stay
        </label>
        <div className="relative min-w-56 flex-1 md:max-w-md">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input id={inputId} type="search" value={typed} onChange={(event) => setTyped(event.target.value)} placeholder="Guest name, reservation number or room" autoComplete="off" className="pl-8 max-md:h-11" />
        </div>
        <p className="text-sm text-muted-foreground">Any date, any status.</p>
      </div>

      {typed.trim() === '' ? null : !asked || settling ? (
        <p className="border-t border-border p-3 text-sm text-muted-foreground">{typed.trim().length < STAY_SEARCH_MIN_LENGTH ? 'Type at least two characters.' : 'Searching…'}</p>
      ) : found.isPending ? (
        <div className="border-t border-border">
          <SkeletonRows rows={2} />
        </div>
      ) : found.isError ? (
        <div className="border-t border-border">
          <ErrorState size="sm" title="The search could not be done" message="Nothing was lost. Try again." onRetry={() => void found.refetch()} />
        </div>
      ) : stays.length === 0 ? (
        <p data-slot="find-stay-none" className="border-t border-border p-3 text-sm text-muted-foreground">
          No stay found for “{search}”. A name can be typed without its marks; a number as R-00369 or 369.
        </p>
      ) : (
        <div className="border-t border-border">
          {/* A common name finds many stays: they scroll here, so the chart below stays within reach. */}
          <ul aria-label="Stays found" className="max-h-96 divide-y divide-border overflow-y-auto">
            {stays.map((stay) => (
              <li key={stay.id}>
                <button
                  type="button"
                  data-slot="found-stay"
                  onClick={() => onOpen(stay.id)}
                  className="flex w-full flex-wrap items-center justify-between gap-x-4 gap-y-1 px-3 py-2.5 text-left transition-colors hover:bg-surface-muted focus-visible:bg-surface-muted focus-visible:outline-offset-[-2px] max-md:min-h-11"
                >
                  <span className="min-w-0">
                    <span className="block truncate font-medium text-foreground">{stay.guestName}</span>
                    <span className="block truncate text-sm text-muted-foreground">
                      {stay.code} · {formatDayMonth(stay.arrival)} to {formatDate(stay.departure)} · Room {stay.roomNumber}
                    </span>
                  </span>
                  <StatusChip tone={RESERVATION_STATUS[stay.status].tone} label={RESERVATION_STATUS[stay.status].label} />
                </button>
              </li>
            ))}
          </ul>
          {found.hasNextPage ? (
            <div className="border-t border-border p-3">
              <Button variant="outline" size="sm" disabled={found.isFetchingNextPage} onClick={() => void found.fetchNextPage()} className="max-md:h-11">
                Show more
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </section>
  )
}
