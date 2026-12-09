import { useQuery } from '@tanstack/react-query'
import { ArrowLeft } from 'lucide-react'

import { Problem } from '@/components/Problem'
import { getFloor } from '@/data/api'
import { describeProblem } from '@/data/errors'
import type { FloorTable } from '@/data/types'
import { EmptyState } from '@/design/patterns/EmptyState'
import { Button } from '@/design/ui/button'
import { Skeleton } from '@/design/ui/skeleton'
import { formatTotals } from '@/domain/tabs'
import { formatTime } from '@/domain/time'
import type { DeviceVenue } from '@/state/device'
import { text } from '@/text'

/** How often the floor is read again while it is on screen: a colleague's tablet serves the same tables. */
const REFRESH_MS = 10_000

/**
 * The venue's tables, area by area. A table that is being served shows what it
 * owes and since when; a free one says so. A tap opens the table.
 *
 * Like the receipts, the floor is never shown from memory: it is read when
 * this screen opens and shown once the answer is in. While it stays open it is
 * read again every few seconds, quietly, because tables are served from more
 * than one tablet.
 */
export function Tables({
  venue,
  onOpen,
  onBack,
}: {
  venue: DeviceVenue
  /** A table was tapped: which one, and what it and its area are called. */
  onOpen: (table: { id: string; label: string; areaName: string }) => void
  onBack: () => void
}) {
  const t = text.tables
  const floor = useQuery({
    // A key of its own and nothing kept: every opening of the screen starts from the server.
    queryKey: ['floor', venue.id, 'screen'],
    queryFn: () => getFloor(venue.id),
    gcTime: 0,
    refetchInterval: REFRESH_MS,
  })
  const areas = floor.data?.areas.filter((area) => area.tables.length > 0) ?? []

  return (
    <div className="min-h-0 flex-1 overflow-y-auto bg-background px-4 py-6">
      <div className="mx-auto w-full max-w-4xl space-y-5">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <h1 className="text-2xl font-semibold tracking-tight text-foreground">{t.title}</h1>
            <p className="text-base text-muted-foreground">{t.hint}</p>
          </div>
          <Button variant="outline" size="touch" onClick={onBack}>
            <ArrowLeft aria-hidden />
            {t.backToTill}
          </Button>
        </div>

        {floor.isPending ? (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {Array.from({ length: 8 }, (_, index) => (
              <Skeleton key={index} className="h-28" />
            ))}
          </div>
        ) : floor.isError ? (
          <div className="space-y-3">
            <Problem message={describeProblem(floor.error)} />
            <Button variant="outline" size="touch" onClick={() => void floor.refetch()}>
              {text.retry}
            </Button>
          </div>
        ) : floor.data === null ? (
          <Problem message={text.problems.tablesOff} />
        ) : areas.length === 0 ? (
          <EmptyState size="sm" title={t.none} />
        ) : (
          areas.map((area) => (
            <section key={area.id} className="space-y-2" aria-label={area.name} data-slot="floor-area">
              <h2 className="text-base font-semibold text-muted-foreground">{area.name}</h2>
              <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                {area.tables.map((table) => (
                  <li key={table.id}>
                    <TableButton table={table} onOpen={() => onOpen({ id: table.id, label: table.label, areaName: area.name })} />
                  </li>
                ))}
              </ul>
            </section>
          ))
        )}
      </div>
    </div>
  )
}

/** One table: a free one is quiet, one being served stands out and says what it owes. */
function TableButton({ table, onOpen }: { table: FloorTable; onOpen: () => void }) {
  const t = text.tables
  const tab = table.openTab
  return (
    <Button
      variant={tab ? 'default' : 'outline'}
      className="h-28 w-full flex-col items-start justify-between gap-1 px-4 py-3 text-left whitespace-normal"
      onClick={onOpen}
      data-slot="table"
      data-open={tab ? 'yes' : 'no'}
    >
      <span className="flex w-full items-baseline justify-between gap-2">
        <span className="text-xl leading-tight font-semibold">{t.table(table.label)}</span>
        <span className={`text-sm ${tab ? 'opacity-80' : 'text-muted-foreground'}`}>{t.seats(table.seats)}</span>
      </span>
      {tab ? (
        <span className="flex w-full items-baseline justify-between gap-2">
          <span className="text-sm opacity-80">{t.since(formatTime(tab.openedAt))}</span>
          <span className="text-xl font-semibold tabular-nums" data-slot="table-total">
            {formatTotals(tab.totals)}
          </span>
        </span>
      ) : (
        <span className="text-base text-muted-foreground">{t.free}</span>
      )}
    </Button>
  )
}
