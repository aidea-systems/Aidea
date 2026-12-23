import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { addDays, format, parse, startOfDay } from 'date-fns'
import { BedDouble, CalendarClock, CalendarPlus, Pencil } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'

import { demoNow, formatDate, formatDateTime, formatDayMonth, formatMoney, weekStart } from '@/core/format'
import { DataTable, PageHeader, RecordDrawer, ReservationStatusFlow, SchedulerGrid, StatusChip, SummaryFacts, type DataTableColumn, type FlowTransition } from '@/design/patterns'
import { Button } from '@/design/ui/button'
import { Label } from '@/design/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/design/ui/select'
import { changeReservationRoom, getHotelBookingOptions, getHotelReservation, getUserNames, listHotelReservations, listRoomChoices, listRooms, setHotelReservationStatus, type HotelReservationView, type StayChangeView } from '@/data/repositories'
import { ModuleTabs, actionMessage, countOf, loadError, statusOf, statusOfAll, useRecordParam, useUnit } from '@/modules/shared'

import { ChangeDatesDialog, ChangeRoomTypeDialog, EditGuestDialog } from '../components/ChangeStay'
import { FindStay } from '../components/FindStay'
import { CheckInDialog, CheckOutDialog, NewReservationDialog } from '../components/StayDialogs'
import { StayFoundItems } from '../components/LostFound'
import { Requests } from '../components/Requests'
import { StayGuests } from '../components/StayGuests'
import { DATE_PARAM, RESERVATION_PATH, RESERVATION_STATUS, RESERVATION_STATUSES, RESERVATION_TRANSITIONS, ROOM_STATUS, dayLabel, guestsOf } from '../lib/labels'

/** The chart shows two weeks at a time. */
const CHART_DAYS = 14
const ALL_FLOORS = 'all'
/** A stay is drawn from the afternoon of arrival to the morning of departure, so two stays can share a day. */
const atHour = (day: Date, hour: number) => new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour)
/** The id the seed and other system work is recorded under. */
const SYSTEM_USER = '00000000-0000-0000-0000-000000000001'

/**
 * Reservations (spec 8.4): the booking chart, rooms by days on the shared
 * SchedulerGrid, and the list. A reservation opens in a drawer with its status
 * flow and the room change; check-in and check-out open their dialogs.
 *
 * The original also links to the guest's profile and shows what is owed. No
 * payment is recorded yet (ADR 0025), so there is no balance; the link to the
 * guest's bill is here, and the bill says what the stay comes to.
 */
export function Reservations() {
  const { unitId, unitName, labelOf, may, sees } = useUnit()
  const today = startOfDay(demoNow())
  const [recordId, setRecord] = useRecordParam()
  const [checkIn, setCheckIn] = useRecordParam('checkin')
  const [checkOut, setCheckOut] = useRecordParam('checkout')
  const [creating, setCreating] = useState<{ arrival?: Date; roomTypeId?: string } | null>(null)
  const [from, setFrom] = useState(() => format(addDays(today, -1), DATE_PARAM))
  const [floor, setFloor] = useState(ALL_FLOORS)
  const start = parse(from, DATE_PARAM, today)
  const canCreate = may('create', 'reservations')
  const names = sees('guest-personal')

  const rooms = useQuery({ queryKey: ['unit', unitId, 'rooms'], queryFn: () => listRooms(unitId) })
  // A month back and two months ahead: everything the chart can be moved to.
  const book = useQuery({ queryKey: ['unit', unitId, 'hotel-reservations'], queryFn: () => listHotelReservations(unitId, { from: addDays(today, -30), to: addDays(today, 61) }) })
  const options = useQuery({ queryKey: ['unit', unitId, 'booking-options'], queryFn: () => getHotelBookingOptions(unitId) })

  const floors = [...new Set((rooms.data ?? []).map((room) => room.floor))].sort((a, b) => a - b)
  const shown = (rooms.data ?? []).filter((room) => floor === ALL_FLOORS || String(room.floor) === floor)
  const end = addDays(start, CHART_DAYS)
  const placed = (book.data ?? []).filter((entry) => entry.status !== 'cancelled' && entry.status !== 'no-show' && entry.arrival < end && entry.departure > start)
  // Week starts to jump to: two weeks back, eight ahead, and the day before today.
  const starts = [addDays(today, -1), ...Array.from({ length: 11 }, (_, index) => addDays(weekStart(today), (index - 2) * 7))]
    .filter((day, index, list) => list.findIndex((other) => other.getTime() === day.getTime()) === index)
    .sort((a, b) => a.getTime() - b.getTime())

  const columns: DataTableColumn<HotelReservationView>[] = [
    {
      id: 'guest',
      header: 'Guest',
      sortValue: (entry) => entry.guestName,
      cell: (entry) => (
        <span className="block min-w-0">
          <span className="block truncate font-medium text-foreground">{entry.guestName}</span>
          <span className="block truncate text-sm text-muted-foreground">{[entry.code, guestsOf(entry)].join(' · ')}</span>
        </span>
      ),
    },
    { id: 'arrival', header: 'Arrival', sortValue: (entry) => entry.arrival, cell: (entry) => formatDate(entry.arrival) },
    { id: 'departure', header: 'Departure', hideOnPhone: true, sortValue: (entry) => entry.departure, cell: (entry) => formatDate(entry.departure) },
    { id: 'nights', header: 'Nights', align: 'right', hideOnPhone: true, sortValue: (entry) => entry.nights, cell: (entry) => entry.nights },
    {
      id: 'room',
      header: 'Room',
      hideOnPhone: true,
      sortValue: (entry) => entry.roomNumber,
      cell: (entry) => (
        <span className="block min-w-0">
          <span className="block text-foreground">{`Room ${entry.roomNumber}`}</span>
          <span className="block truncate text-sm text-muted-foreground">{entry.roomTypeName}</span>
        </span>
      ),
    },
    { id: 'channel', header: 'Channel', hideOnPhone: true, sortValue: (entry) => entry.channel, cell: (entry) => entry.channel },
    {
      id: 'status',
      header: 'Status',
      sortValue: (entry) => RESERVATION_STATUSES.findIndex((status) => status.id === entry.status),
      cell: (entry) => <StatusChip tone={RESERVATION_STATUS[entry.status].tone} label={RESERVATION_STATUS[entry.status].label} />,
    },
  ]

  const chart = (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="grid gap-1.5">
          <Label htmlFor="chart-from">From</Label>
          <Select value={from} onValueChange={setFrom}>
            <SelectTrigger id="chart-from" className="min-w-48 max-md:h-11">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {starts.map((day) => (
                <SelectItem key={day.getTime()} value={format(day, DATE_PARAM)}>
                  {dayLabel(day)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="chart-floor">Floor</Label>
          <Select value={floor} onValueChange={setFloor}>
            <SelectTrigger id="chart-floor" className="min-w-36 max-md:h-11">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL_FLOORS}>All floors</SelectItem>
              {floors.map((entry) => (
                <SelectItem key={entry} value={String(entry)}>
                  Floor {entry}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <p className="text-sm text-muted-foreground">{`${formatDayMonth(start)} to ${formatDayMonth(addDays(end, -1))} · ${countOf(shown.length, 'room')}`}</p>
      </div>

      <SchedulerGrid
        label={`Booking chart from ${formatDate(start)}: rooms by days`}
        resourceHeader="Room"
        resources={shown.map((room) => ({ id: room.id, label: room.number, sublabel: room.typeName, group: `Floor ${room.floor}` }))}
        items={[
          ...placed.map((entry) => ({
            id: entry.id,
            resourceId: entry.roomId,
            start: atHour(entry.arrival, 14),
            end: atHour(entry.departure, 11),
            label: names ? entry.guestName : entry.code,
            statusLabel: RESERVATION_STATUS[entry.status].label,
            tone: RESERVATION_STATUS[entry.status].tone,
          })),
          // A room that cannot be sold is blocked from the day it went out of order.
          ...shown
            .filter((room) => room.status === 'out-of-order')
            .map((room) => ({ id: `out:${room.id}`, resourceId: room.id, start: room.outOfOrder?.since ?? start, end, label: 'Out of order', statusLabel: room.outOfOrder?.reason ?? ROOM_STATUS['out-of-order'].label, tone: ROOM_STATUS['out-of-order'].tone })),
        ]}
        start={start}
        columns={CHART_DAYS}
        step="day"
        now={today >= start && today < end ? demoNow() : undefined}
        legend={[...RESERVATION_PATH.map((id) => ({ label: RESERVATION_STATUS[id].label, tone: RESERVATION_STATUS[id].tone })), { label: ROOM_STATUS['out-of-order'].label, tone: ROOM_STATUS['out-of-order'].tone }]}
        selectedItemId={recordId ?? undefined}
        onItemSelect={(item) => (item.id.startsWith('out:') ? undefined : setRecord(item.id))}
        onSlotSelect={canCreate ? (slot) => (slot.start >= today ? setCreating({ arrival: startOfDay(slot.start), roomTypeId: shown.find((room) => room.id === slot.resourceId)?.typeId }) : undefined) : undefined}
        status={statusOfAll(rooms, book)}
        error={loadError('The booking chart', rooms, book)}
        empty={{ title: 'No rooms on this floor', description: 'Choose another floor to see its rooms.' }}
      />
    </div>
  )

  const list = (
    <DataTable
      label="Reservations"
      rows={book.data ?? []}
      columns={columns}
      getRowId={(entry) => entry.id}
      searchText={(entry) => `${entry.guestName} ${entry.code} ${entry.roomNumber} ${entry.roomTypeName} ${entry.channel}`}
      searchPlaceholder="Search reservations"
      filters={[
        { id: 'status', label: 'Status', options: RESERVATION_STATUSES.map((entry) => ({ value: entry.id, label: entry.label })), matches: (entry, value) => entry.status === value },
        { id: 'type', label: 'Room type', options: (options.data?.roomTypes ?? []).map((entry) => ({ value: entry.id, label: entry.name })), matches: (entry, value) => entry.roomTypeId === value },
        { id: 'channel', label: 'Channel', options: (options.data?.channels ?? []).map((entry) => ({ value: entry, label: entry })), matches: (entry, value) => entry.channel === value },
      ]}
      pageSize={12}
      initialSort={{ columnId: 'arrival', direction: 'desc' }}
      onRowClick={(entry) => setRecord(entry.id)}
      selectedRowId={recordId ?? undefined}
      status={statusOf(book)}
      error={loadError('The reservations', book)}
      empty={{ title: 'No reservations', description: 'A reservation appears here as soon as it is taken, with the room held for it.' }}
    />
  )

  return (
    <div data-slot="hotel-reservations" className="space-y-6">
      <PageHeader
        title={labelOf('reservations', 'Reservations')}
        context={unitName}
        primaryAction={
          canCreate ? (
            <Button onClick={() => setCreating({})} className="max-md:h-11">
              <CalendarPlus aria-hidden />
              New reservation
            </Button>
          ) : undefined
        }
      />

      {/* For whoever sees guests' names: a search is by name, and finds stays that the chart and the list below do not hold. */}
      {names ? <FindStay onOpen={setRecord} /> : null}

      <ModuleTabs
        label="Reservation views"
        tabs={[
          { id: 'chart', label: 'Booking chart', content: chart },
          { id: 'list', label: 'List', count: book.data?.length, content: list },
        ]}
      />

      <ReservationDrawer reservationId={recordId} onClose={() => setRecord(null)} onCheckIn={setCheckIn} onCheckOut={setCheckOut} />
      <CheckInDialog reservationId={checkIn} onClose={() => setCheckIn(null)} />
      <CheckOutDialog reservationId={checkOut} onClose={() => setCheckOut(null)} />
      {canCreate ? (
        <NewReservationDialog
          open={creating !== null}
          arrival={creating?.arrival}
          roomTypeId={creating?.roomTypeId}
          onOpenChange={(next) => (next ? undefined : setCreating(null))}
          onCreated={(reservation) => {
            setCreating(null)
            setRecord(reservation.id)
          }}
        />
      ) : null}
    </div>
  )
}

function ReservationDrawer({ reservationId, onClose, onCheckIn, onCheckOut }: { reservationId: string | null; onClose: () => void; onCheckIn: (id: string) => void; onCheckOut: (id: string) => void }) {
  const { unitId, may, linkTo, userId, userName } = useUnit()
  const queryClient = useQueryClient()
  const today = startOfDay(demoNow())
  const query = useQuery({ queryKey: ['unit', unitId, 'hotel-reservation', reservationId], queryFn: () => getHotelReservation(unitId, reservationId ?? ''), enabled: reservationId !== null, retry: false })
  const reservation = query.data
  const status = reservation ? RESERVATION_STATUS[reservation.status] : undefined
  const canEdit = may('edit', 'reservations')
  // Not in the original: the dates of a stay and its guest can be changed after it is made.
  const [changing, setChanging] = useState<'dates' | 'guest' | 'terms' | null>(null)
  const holdsRoom = reservation ? reservation.status === 'booked' || reservation.status === 'confirmed' || reservation.status === 'in-house' : false
  // Not arrived yet: the room type, the rate plan and the price can still change.
  const notArrived = reservation ? reservation.status === 'booked' || reservation.status === 'confirmed' : false
  // A bill has something on it from check-in on.
  const bill = reservation && (reservation.status === 'in-house' || reservation.status === 'checked-out') ? linkTo(`reservations/${reservation.id}/bill`) : null
  // The server records who by their id. The names come from the users' profiles; someone nobody has named
  // yet, and anyone when the names cannot be read, is "Another user".
  const names = useQuery({ queryKey: ['user-names'], queryFn: getUserNames, enabled: reservationId !== null, staleTime: 5 * 60_000 })
  const nameOf = (id: string) => (id === SYSTEM_USER ? 'Sample data' : (names.data?.[id] ?? (id === userId ? userName : 'Another user')))

  const allowed = (transition: FlowTransition) => {
    if (!reservation || !canEdit) return false
    // A guest is checked in from the day of arrival; a no-show is only known then too.
    if (transition.to === 'in-house' || transition.to === 'no-show') return reservation.arrival <= today
    return true
  }
  const move = async (transition: FlowTransition) => {
    if (!reservation) return
    if (transition.to === 'in-house') return onCheckIn(reservation.id)
    if (transition.to === 'checked-out') return onCheckOut(reservation.id)
    try {
      const moved = await setHotelReservationStatus(unitId, reservation.id, transition.to as 'confirmed' | 'cancelled' | 'no-show')
      // Cancelling frees a room: the chart, the list and the rooms all change.
      await queryClient.invalidateQueries({ queryKey: ['unit', unitId] })
      toast.success(`${moved.guestName}: ${RESERVATION_STATUS[moved.status].label.toLowerCase()}`)
    } catch (error) {
      toast.error(actionMessage(error))
    }
  }

  return (
    <RecordDrawer
      open={reservationId !== null}
      onOpenChange={(next) => (next ? undefined : onClose())}
      title={reservation?.guestName ?? 'Reservation'}
      subtitle={reservation ? `${reservation.code} · ${formatDayMonth(reservation.arrival)} to ${formatDate(reservation.departure)}` : undefined}
      chip={status ? <StatusChip tone={status.tone} label={status.label} /> : undefined}
      status={reservationId === null ? 'ready' : (statusOf(query) ?? 'ready')}
      error={{ title: 'Reservation not found', message: 'It may belong to another property.' }}
      fullPageHref={bill ?? undefined}
      summary={
        reservation ? (
          <div className="space-y-4">
            <SummaryFacts
              facts={[
                { label: 'Guests', value: guestsOf(reservation) },
                { label: 'Nights', value: String(reservation.nights) },
                { label: holdsRoom ? 'Room' : 'Room held', value: `${reservation.roomNumber} · ${reservation.roomTypeName}` },
                { label: 'Rate', value: `${reservation.ratePlanName} · ${formatMoney(reservation.rate)} a night with VAT` },
                { label: 'Channel', value: reservation.channel },
                ...(reservation.checkedInAt ? [{ label: 'Checked in', value: formatDateTime(reservation.checkedInAt) }] : []),
                ...(reservation.checkedOutAt ? [{ label: 'Checked out', value: formatDateTime(reservation.checkedOutAt) }] : []),
                ...(reservation.guestEmail ? [{ label: 'Email', value: reservation.guestEmail }] : []),
                ...(reservation.guestPhone ? [{ label: 'Phone', value: reservation.guestPhone }] : []),
              ]}
            />
            {reservation.requests ? (
              <p data-slot="reservation-note" className="text-base text-foreground">
                <span className="text-muted-foreground">Note: </span>
                {reservation.requests}
              </p>
            ) : null}
            {bill ? (
              <div className="flex flex-wrap gap-x-4 gap-y-2">
                <Link to={bill} className="text-sm font-medium text-primary hover:underline">
                  Open the guest bill
                </Link>
              </div>
            ) : null}
            <ReservationStatusFlow
              statuses={RESERVATION_STATUSES}
              transitions={RESERVATION_TRANSITIONS}
              currentId={reservation.status}
              path={RESERVATION_PATH}
              history={reservation.history.map((event, index) => ({ id: `${reservation.id}:${index}`, statusId: event.status, at: event.at, by: nameOf(event.by), note: event.note }))}
              onTransition={move}
              canTransition={allowed}
            />
            {reservation.changes.length > 0 ? (
              <div data-slot="stay-changes" className="grid gap-1.5 border-t border-border pt-4">
                <p className="text-sm font-medium text-foreground">Changes</p>
                <ul className="space-y-1.5">
                  {reservation.changes.map((change) => (
                    <li key={`${change.kind}:${change.at.getTime()}`} className="text-sm text-muted-foreground">
                      <span className="text-foreground">{changeOf(change)}</span> · {nameOf(change.by)} · {formatDateTime(change.at)}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {canEdit && holdsRoom ? (
              <div data-slot="change-stay" className="flex flex-wrap gap-2 border-t border-border pt-4">
                <Button variant="outline" onClick={() => setChanging('dates')} className="max-md:h-11 max-md:flex-1">
                  <CalendarClock aria-hidden />
                  {reservation.status === 'in-house' ? 'Extend or shorten stay' : 'Change dates'}
                </Button>
                <Button variant="outline" onClick={() => setChanging('guest')} className="max-md:h-11 max-md:flex-1">
                  <Pencil aria-hidden />
                  Edit guest and note
                </Button>
                {/* Only before the guest arrives: from check-in on the nights are sold at the stay's price. */}
                {notArrived ? (
                  <Button variant="outline" onClick={() => setChanging('terms')} className="max-md:h-11 max-md:flex-1">
                    <BedDouble aria-hidden />
                    Change room type
                  </Button>
                ) : null}
              </div>
            ) : null}
            {canEdit && holdsRoom ? (
              <>
                <ChangeDatesDialog key={`dates:${reservation.id}:${reservation.arrival.getTime()}:${reservation.departure.getTime()}`} reservation={reservation} open={changing === 'dates'} onOpenChange={(next) => setChanging(next ? 'dates' : null)} />
                <EditGuestDialog
                  key={`guest:${reservation.id}:${reservation.guestName}:${reservation.guestEmail ?? ''}:${reservation.guestPhone ?? ''}:${reservation.adults}:${reservation.children}:${reservation.requests ?? ''}`}
                  reservation={reservation}
                  open={changing === 'guest'}
                  onOpenChange={(next) => setChanging(next ? 'guest' : null)}
                />
                {notArrived ? (
                  <ChangeRoomTypeDialog
                    key={`terms:${reservation.id}:${reservation.roomTypeId}:${reservation.ratePlanId}:${reservation.rate}`}
                    reservation={reservation}
                    open={changing === 'terms'}
                    onOpenChange={(next) => setChanging(next ? 'terms' : null)}
                  />
                ) : null}
              </>
            ) : null}
            {canEdit && holdsRoom ? <ChangeRoom key={`${reservation.id}:${reservation.roomId}`} reservation={reservation} /> : null}
            {/* Not in the original: what the guest asked for, said once here and sent to the department it belongs to. */}
            {reservation.status === 'cancelled' || reservation.status === 'no-show' ? null : (
              <Requests room={{ id: reservation.roomId, number: reservation.roomNumber }} reservationId={reservation.id} canAsk={holdsRoom} />
            )}
            {/* Not in the original: what was found in the room after the guest left it. */}
            {reservation.status === 'in-house' || reservation.status === 'checked-out' ? <StayFoundItems reservationId={reservation.id} /> : null}
            {/* Not in the original: who actually stays, for the report the law asks and the tourist tax per person. */}
            {reservation.status === 'cancelled' || reservation.status === 'no-show' ? null : <StayGuests reservationId={reservation.id} canEdit={canEdit} />}
          </div>
        ) : undefined
      }
    />
  )
}

/** "Dates: 10 Dec to 12 Dec 2026 → 10 Dec to 14 Dec 2026", with the rooms when the change took it to another; what of the guest was corrected and whether the note was changed, never the values; or the room type, plan, room and price before and after. */
function changeOf(change: StayChangeView): string {
  if (change.kind === 'guest') {
    // The note is the reservation's, not a particular of the guest: it is said apart.
    const guest = change.fields.filter((field) => field !== 'note')
    return [guest.length > 0 ? `Guest corrected: ${guest.join(', ')}` : undefined, change.fields.includes('note') ? 'Note changed' : undefined].filter(Boolean).join('; ')
  }
  if (change.kind === 'terms') {
    // Only what differs, and the price always: kept, or from what to what.
    const { from, to } = change
    return [
      from.roomType === to.roomType ? undefined : `Room type: ${from.roomType} → ${to.roomType}`,
      from.ratePlan === to.ratePlan ? undefined : `Rate plan: ${from.ratePlan} → ${to.ratePlan}`,
      from.room === to.room ? undefined : `room ${from.room} → ${to.room}`,
      from.rate === to.rate ? `price kept at ${formatMoney(to.rate)} a night` : `price ${formatMoney(from.rate)} → ${formatMoney(to.rate)} a night`,
    ]
      .filter(Boolean)
      .join('; ')
  }
  const stay = (dates: { arrival: Date; departure: Date }) => `${formatDayMonth(dates.arrival)} to ${formatDate(dates.departure)}`
  const rooms = change.from.room === change.to.room ? '' : `, room ${change.from.room} → ${change.to.room}`
  return `Dates: ${stay(change.from)} → ${stay(change.to)}${rooms}`
}

/** Change room: another room of the same type that is free for the whole stay. */
function ChangeRoom({ reservation }: { reservation: HotelReservationView }) {
  const { unitId } = useUnit()
  const queryClient = useQueryClient()
  const [roomId, setRoomId] = useState('')
  const choices = useQuery({ queryKey: ['unit', unitId, 'hotel-reservation', reservation.id, 'room-choices'], queryFn: () => listRoomChoices(unitId, reservation.id) })
  const inHouse = reservation.status === 'in-house'
  // A guest who is in the house can only move into a room that is ready.
  const others = (choices.data ?? []).filter((room) => !room.held && (!inHouse || room.ready))
  const move = useMutation({
    mutationFn: () => changeReservationRoom(unitId, reservation.id, roomId),
    onSuccess: async (moved) => {
      await queryClient.invalidateQueries({ queryKey: ['unit', unitId] })
      toast.success(`${moved.guestName} moved to room ${moved.roomNumber}`)
    },
    onError: (error) => toast.error(actionMessage(error)),
  })
  return (
    <div data-slot="change-room" className="grid gap-1.5 border-t border-border pt-4">
      <Label htmlFor="change-room">Change room</Label>
      <div className="flex flex-wrap gap-2">
        <Select value={roomId || undefined} onValueChange={setRoomId}>
          <SelectTrigger id="change-room" className="min-w-0 flex-1 max-md:h-11">
            <SelectValue placeholder={choices.isPending ? 'Loading rooms…' : others.length === 0 ? 'No other room is free' : 'Choose a room'} />
          </SelectTrigger>
          <SelectContent>
            {others.map((room) => (
              <SelectItem key={room.id} value={room.id}>
                {`Room ${room.number} · floor ${room.floor} · ${ROOM_STATUS[room.status].label.toLowerCase()}`}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {roomId ? (
          <Button variant="outline" onClick={() => move.mutate()} disabled={move.isPending} className="max-md:h-11">
            Move
          </Button>
        ) : null}
      </div>
      <p className="text-sm text-muted-foreground">{inHouse ? 'Rooms of the same type that are ready. The room the guest leaves is dirty until it is marked clean.' : 'Rooms of the same type that are free for the whole stay.'}</p>
    </div>
  )
}
