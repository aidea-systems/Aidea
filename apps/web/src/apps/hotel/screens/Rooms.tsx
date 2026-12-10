import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Link } from 'react-router'

import { formatDayMonth } from '@/core/format'
import { PageHeader } from '@/design/patterns'
import { Label } from '@/design/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/design/ui/select'
import { listRooms, type RoomView } from '@/data/repositories'
import { Panel, countOf, loadError, statusOf, useUnit } from '@/modules/shared'

const ALL = 'all'

/**
 * Rooms (spec 8.4): every room by floor with its type, who holds it tonight
 * and its next arrival. A room that is held opens that reservation.
 *
 * The original is built around a room's status (occupied, clean, dirty, out
 * of order): four figures at the top, a filter by status, the status on every
 * tile, and a drawer with the room's maintenance and consumption where it is
 * taken out of order. No status is recorded yet (ADR 0024), so none of that is
 * on the screen; it comes back with arrivals, departures and housekeeping.
 */
export function Rooms() {
  const { unitId, unitName, labelOf, linkTo } = useUnit()
  const [type, setType] = useState(ALL)
  const rooms = useQuery({ queryKey: ['unit', unitId, 'rooms'], queryFn: () => listRooms(unitId) })
  const all = rooms.data ?? []
  const types = [...new Map(all.map((room) => [room.typeId, room.typeName])).entries()]
  const shown = all.filter((room) => type === ALL || room.typeId === type)
  const floors = [...new Set(all.map((room) => room.floor))].sort((a, b) => a - b)
  const held = all.filter((room) => room.heldTonight).length

  return (
    <div data-slot="rooms" className="space-y-6">
      <PageHeader title={labelOf('rooms', 'Rooms')} context={unitName} />

      <Panel
        title="Rooms by floor"
        description={rooms.data ? `${countOf(shown.length, 'room')} shown · ${held} of ${countOf(all.length, 'room')} held for tonight` : undefined}
        status={statusOf(rooms) ?? (all.length === 0 ? 'empty' : undefined)}
        empty={{ title: 'No rooms yet', description: 'Rooms appear here once the property has them.' }}
        error={loadError('The rooms', rooms)}
        aside={
          <div className="grid gap-1">
            <Label htmlFor="room-type" className="sr-only">
              Room type
            </Label>
            <Select value={type} onValueChange={setType}>
              <SelectTrigger id="room-type" size="sm" className="min-w-40 max-md:h-11">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>Every room type</SelectItem>
                {types.map(([id, name]) => (
                  <SelectItem key={id} value={id}>
                    {name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        }
      >
        <div className="space-y-5">
          {floors.map((floor) => {
            const onFloor = shown.filter((room) => room.floor === floor)
            if (onFloor.length === 0) return null
            return (
              <section key={floor} aria-label={`Floor ${floor}`} className="space-y-2">
                <h3 className="text-sm font-semibold text-muted-foreground">{`Floor ${floor} · ${countOf(onFloor.length, 'room')}`}</h3>
                <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-6">
                  {onFloor.map((room) => (
                    <li key={room.id} className="min-w-0">
                      <RoomTile room={room} href={linkTo('reservations', { tab: 'list', record: (room.heldTonight ?? room.nextArrival)?.reservationId ?? '' })} />
                    </li>
                  ))}
                </ul>
              </section>
            )
          })}
        </div>
      </Panel>
    </div>
  )
}

/** A room: its number and type, and the reservation that holds it tonight or next. Held, it opens that reservation. */
function RoomTile({ room, href }: { room: RoomView; href: string | null }) {
  const reservation = room.heldTonight ?? room.nextArrival
  const line = room.heldTonight
    ? `${room.heldTonight.guestName} · until ${formatDayMonth(room.heldTonight.departure)}`
    : room.nextArrival
      ? `Next arrival ${formatDayMonth(room.nextArrival.arrival)}`
      : 'No reservation ahead'
  const tile = 'flex h-full w-full min-w-0 flex-col items-start gap-1.5 rounded-md border bg-surface p-3 text-left'
  const body = (
    <>
      <span className="flex w-full items-baseline justify-between gap-2">
        <span className="text-lg font-semibold text-foreground">{room.number}</span>
        <span className={`text-sm font-medium ${room.heldTonight ? 'text-foreground' : 'text-muted-foreground'}`}>{room.heldTonight ? 'Held tonight' : 'Free tonight'}</span>
      </span>
      <span className="block w-full truncate text-sm text-muted-foreground">{room.typeName}</span>
      <span className="block w-full truncate text-sm text-foreground">{line}</span>
    </>
  )
  return reservation && href ? (
    <Link
      to={href}
      data-slot="room-tile"
      data-held={room.heldTonight ? 'yes' : 'no'}
      aria-label={`Room ${room.number}, ${room.typeName}, ${line}`}
      className={`${tile} border-border hover:bg-surface-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring`}
    >
      {body}
    </Link>
  ) : (
    <div data-slot="room-tile" data-held="no" className={`${tile} border-border`}>
      {body}
    </div>
  )
}
