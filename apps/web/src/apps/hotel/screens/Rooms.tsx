import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Ban, Pencil, Plus, Sparkles, Wrench } from 'lucide-react'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { z } from 'zod'

import { demoNow, formatDate, formatDayMonth, formatNumber } from '@/core/format'
import { EmptyState, KpiCard, PageHeader, RecordDrawer, StatusChip, SummaryFacts } from '@/design/patterns'
import { Button } from '@/design/ui/button'
import { Label } from '@/design/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/design/ui/select'
import { Textarea } from '@/design/ui/textarea'
import { getRoom, listRooms, markRoomClean, returnRoomToService, setRoomActive, setRoomOutOfOrder, type RoomDetailView, type RoomView } from '@/data/repositories'
import { Field, FormDialog, ModuleTabs, Panel, actionMessage, countOf, define, loadError, statusOf, useRecordParam, useUnit } from '@/modules/shared'

import { BillSettings } from '../components/BillSettings'
import { ReportIssue, RoomFaults } from '../components/Faults'
import { MinibarItems } from '../components/MinibarItems'
import { RatePlans } from '../components/RatePlans'
import { Requests } from '../components/Requests'
import { AddRoomDialog, EditRoomDialog, RoomsNotInUse } from '../components/RoomForms'
import { RoomTypes } from '../components/RoomTypes'
import { RESERVATION_STATUS, ROOM_STATUS, ROOM_STATUSES } from '../lib/labels'
import { useHotelSetup } from '../lib/setup'

const SOURCE = 'Room status kept by the front desk'
const ALL = 'all'

/**
 * Rooms (spec 8.4): every room by floor with its status, type and next arrival.
 * A room opens in a drawer with its stays, and can be taken out of order there.
 *
 * The drawer of the original also has the room's maintenance and what its
 * cleans used, and a button to report a fault. Nothing records those yet
 * (ADR 0024); they come back with room standards and maintenance.
 *
 * One button here is not in the original: "Mark as clean". There a room is
 * made clean only by housekeeping's tasks. Here the reception can also say
 * so: a task can lag behind the room, and the button finishes the room's
 * task on the housekeeping board, so the two cannot disagree (kept when
 * housekeeping was built; ADR 0024, "Housekeeping: cleaning tasks").
 *
 * The hotel's own setup is not in the original either, whose rooms and
 * prices are generated (decided with the user). Whoever runs the hotel gets
 * tabs here: the rooms as everyone sees them, with "Add room", a room's
 * number and floor, and taking a room out of use; the room types with their
 * prices; the rate plans; and, for an owner, what a bill is worked out
 * from. The reception has one tab, so it sees the screen as it was.
 */
export function Rooms() {
  const { unitId, unitName, labelOf, may, access } = useUnit()
  const [recordId, setRecord] = useRecordParam()
  // Whoever runs the hotel sets up what it lets. The server asks the same of them.
  const canManage = may('manage', 'rooms')
  // The bill settings are chosen from the company's tax classes and accounts, which only an owner may read.
  const owner = access.canOpenAdmin('users')
  const setup = useHotelSetup(canManage)
  const [adding, setAdding] = useState(false)
  const [status, setStatus] = useState(ALL)
  const [type, setType] = useState(ALL)
  const rooms = useQuery({ queryKey: ['unit', unitId, 'rooms'], queryFn: () => listRooms(unitId) })
  const all = rooms.data ?? []
  const now = demoNow()
  const count = (wanted: RoomView['status']) => all.filter((room) => room.status === wanted).length
  const types = [...new Map(all.map((room) => [room.typeId, room.typeName])).entries()]
  const shown = all.filter((room) => (status === ALL || room.status === status) && (type === ALL || room.typeId === type))
  const floors = [...new Set(all.map((room) => room.floor))].sort((a, b) => a - b)
  const kpi = { status: statusOf(rooms), error: loadError('The rooms', rooms) }
  const total = `${countOf(all.length, 'room')} in the property.`

  // The first tab: every room by floor and, for whoever runs the hotel, the rooms taken out of use under them.
  const board = (
    <>
      <Panel
        title="Rooms by floor"
        description={rooms.data ? `${countOf(shown.length, 'room')} shown` : undefined}
        status={statusOf(rooms) ?? (shown.length === 0 ? 'empty' : undefined)}
        empty={all.length === 0 ? { title: 'No rooms yet', description: canManage ? 'Add the room types on their tab first, then each room with “Add room”.' : 'Whoever runs the hotel adds its rooms.' } : { title: 'No room matches', description: 'Clear the filters to see every room.' }}
        error={loadError('The rooms', rooms)}
        aside={
          <div className="flex flex-wrap items-end gap-2">
            <div className="grid gap-1">
              <Label htmlFor="room-status" className="sr-only">
                Status
              </Label>
              <Select value={status} onValueChange={setStatus}>
                <SelectTrigger id="room-status" size="sm" className="min-w-36 max-md:h-11">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>Every status</SelectItem>
                  {ROOM_STATUSES.map((entry) => (
                    <SelectItem key={entry} value={entry}>
                      {ROOM_STATUS[entry].label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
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
                      <RoomTile room={room} selected={room.id === recordId} onOpen={() => setRecord(room.id)} />
                    </li>
                  ))}
                </ul>
              </section>
            )
          })}
        </div>
      </Panel>
      {canManage ? <RoomsNotInUse rooms={(setup.data?.rooms ?? []).filter((room) => !room.active)} /> : null}
    </>
  )

  return (
    <div data-slot="rooms" className="space-y-6">
      <PageHeader
        title={labelOf('rooms', 'Rooms')}
        context={unitName}
        primaryAction={
          canManage ? (
            <Button onClick={() => setAdding(true)} className="max-md:h-11">
              <Plus aria-hidden />
              Add room
            </Button>
          ) : undefined
        }
      />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard label="Ready for a guest" value={rooms.data ? formatNumber(count('clean') + count('inspected')) : undefined} {...kpi} definition={define('Rooms that are clean or inspected and have no guest in them.', SOURCE, now, total)} />
        <KpiCard label="Occupied" value={rooms.data ? formatNumber(count('occupied')) : undefined} {...kpi} definition={define('Rooms with a guest checked in.', SOURCE, now, total)} />
        <KpiCard label="To clean" value={rooms.data ? formatNumber(count('dirty')) : undefined} {...kpi} definition={define('Rooms a guest has left that have not been cleaned yet.', SOURCE, now, total)} footer={rooms.data ? <p className="text-sm text-muted-foreground">{`${all.filter((room) => room.status === 'dirty' && room.arrivingToday).length} of them with an arrival today`}</p> : undefined} />
        <KpiCard label="Out of order" value={rooms.data ? formatNumber(count('out-of-order')) : undefined} {...kpi} definition={define('Rooms that cannot be sold until a fault is repaired. They are not counted as available in occupancy.', SOURCE, now, total)} />
      </div>

      <ModuleTabs
        label="Rooms and their setup"
        tabs={[
          { id: 'rooms', label: 'Rooms', content: board },
          ...(canManage
            ? [
                { id: 'room-types', label: 'Room types', content: <RoomTypes /> },
                { id: 'rate-plans', label: 'Rate plans', content: <RatePlans /> },
                { id: 'minibar', label: 'Minibar', content: <MinibarItems owner={owner} /> },
              ]
            : []),
          ...(canManage && owner ? [{ id: 'bill-settings', label: 'Bill settings', content: <BillSettings /> }] : []),
        ]}
      />

      <RoomDrawer roomId={recordId} onClose={() => setRecord(null)} />
      {canManage && setup.data ? <AddRoomDialog types={setup.data.roomTypes} open={adding} onOpenChange={setAdding} /> : null}
    </div>
  )
}

function RoomTile({ room, selected, onOpen }: { room: RoomView; selected: boolean; onOpen: () => void }) {
  const status = ROOM_STATUS[room.status]
  const line = room.status === 'out-of-order' ? (room.outOfOrder?.reason ?? 'Cannot be sold') : room.guest ? `${room.guest.guestName} · until ${formatDayMonth(room.guest.departure)}` : room.nextArrival ? `Next arrival ${room.arrivingToday ? 'today' : formatDayMonth(room.nextArrival.arrival)}` : 'No arrival booked'
  return (
    <button
      type="button"
      onClick={onOpen}
      data-slot="room-tile"
      data-status={room.status}
      aria-label={`Room ${room.number}, ${room.typeName}, ${status.label}`}
      aria-current={selected ? 'true' : undefined}
      className={`flex h-full w-full min-w-0 flex-col items-start gap-1.5 rounded-md border bg-surface p-3 text-left hover:bg-surface-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring ${selected ? 'border-primary' : 'border-border'}`}
    >
      <span className="flex w-full items-center justify-between gap-2">
        <span className="text-lg font-semibold text-foreground">{room.number}</span>
        <StatusChip tone={status.tone} label={status.label} size="sm" />
      </span>
      <span className="block w-full truncate text-sm text-muted-foreground">{room.typeName}</span>
      <span className="block w-full truncate text-sm text-foreground">{line}</span>
    </button>
  )
}

function RoomDrawer({ roomId, onClose }: { roomId: string | null; onClose: () => void }) {
  const { unitId, may, sees, linkTo } = useUnit()
  const queryClient = useQueryClient()
  const [closing, setClosing] = useState(false)
  const [reporting, setReporting] = useState(false)
  // A fault opened from Maintenance or Tasks brings itself as the reason, should the room have to go out of order for it.
  const [fault] = useRecordParam('fault')
  // Faults are tasks: reported and read only where the reader has Tasks and they are switched on.
  const faultsHere = linkTo('tasks') !== null
  const query = useQuery({ queryKey: ['unit', unitId, 'hotel-room', roomId], queryFn: () => getRoom(unitId, roomId ?? ''), enabled: roomId !== null, retry: false })
  const room = query.data
  const status = room ? ROOM_STATUS[room.status] : undefined
  const canEdit = may('edit', 'rooms')
  // Not in the original: whoever runs the hotel changes a room's number and floor and takes it out of use.
  const canManage = may('manage', 'rooms')
  const [editing, setEditing] = useState(false)
  const names = sees('guest-personal')
  // The tiles, the front desk and the booking chart all show a room's status.
  const changed = () => queryClient.invalidateQueries({ queryKey: ['unit', unitId] })
  const back = useMutation({
    mutationFn: () => returnRoomToService(unitId, room?.id ?? ''),
    onSuccess: async (done) => {
      await changed()
      toast.success(`Room ${done.number} is back in service. It is dirty and on the housekeeping list.`)
    },
    onError: (error) => toast.error(actionMessage(error)),
  })
  const cleaned = useMutation({
    mutationFn: () => markRoomClean(unitId, room?.id ?? ''),
    onSuccess: async (done) => {
      await changed()
      toast.success(`Room ${done.number} is clean and ready for a guest`)
    },
    onError: (error) => toast.error(actionMessage(error)),
  })
  const outOfUse = useMutation({
    mutationFn: () => setRoomActive(unitId, room?.id ?? '', false),
    onSuccess: async (done) => {
      await changed()
      toast.success(`Room ${done.number} is out of use. It is listed under the floors and can be brought back.`)
      // It has left the board.
      onClose()
    },
    onError: (error) => toast.error(actionMessage(error)),
  })

  return (
    <>
      <RecordDrawer
        open={roomId !== null}
        onOpenChange={(next) => (next ? undefined : onClose())}
        title={room ? `Room ${room.number}` : 'Room'}
        subtitle={room ? `${room.typeName} · floor ${room.floor}` : undefined}
        chip={status ? <StatusChip tone={status.tone} label={status.label} /> : undefined}
        status={roomId === null ? 'ready' : (statusOf(query) ?? 'ready')}
        error={{ title: 'Room not found', message: 'It may belong to another property.' }}
        summary={
          room ? (
            <div className="space-y-4">
              {room.outOfOrder ? <StatusChip tone="bad" label={`Out of order since ${formatDate(room.outOfOrder.since)}`} /> : null}
              <SummaryFacts
                facts={[
                  { label: 'Status', value: `${status?.label ?? ''}: ${status?.hint.toLowerCase() ?? ''}` },
                  ...(room.outOfOrder ? [{ label: 'Reason', value: room.outOfOrder.reason }] : []),
                  { label: 'Guest now', value: room.guest ? `${names ? room.guest.guestName : 'A guest'}, until ${formatDate(room.guest.departure)}` : 'Nobody' },
                  { label: 'Next arrival', value: room.nextArrival ? `${names ? room.nextArrival.guestName : 'A guest'}, ${formatDate(room.nextArrival.arrival)}` : 'None booked' },
                ]}
              />
              {/* Not in the original: what was asked for this room. With a guest in it, a request is theirs and stays with their stay. Its faults are on the Maintenance tab. */}
              <Requests room={{ id: room.id, number: room.number }} {...(room.guest ? { reservationId: room.guest.reservationId } : {})} aboutRoom canAsk={room.status !== 'out-of-order'} />
            </div>
          ) : undefined
        }
        tabs={
          room
            ? [
                { id: 'stays', label: 'Stays', content: <Stays room={room} names={names} /> },
                // The original's Maintenance tab: the faults reported for this room.
                ...(faultsHere ? [{ id: 'maintenance', label: 'Maintenance', content: <RoomFaults room={{ id: room.id, number: room.number }} /> }] : []),
              ]
            : undefined
        }
        actions={
          room && canEdit ? (
            <div className="flex flex-wrap gap-2">
              {room.status === 'dirty' ? (
                <Button onClick={() => cleaned.mutate()} disabled={cleaned.isPending} className="max-md:h-11 max-md:flex-1">
                  <Sparkles aria-hidden />
                  Mark as clean
                </Button>
              ) : null}
              {room.status === 'out-of-order' ? (
                <Button onClick={() => back.mutate()} disabled={back.isPending} className="max-md:h-11 max-md:flex-1">
                  Return to service
                </Button>
              ) : null}
              {room.status !== 'out-of-order' && room.status !== 'occupied' ? (
                <Button variant="outline" onClick={() => setClosing(true)} className="max-md:h-11 max-md:flex-1">
                  <Ban aria-hidden />
                  Set out of order
                </Button>
              ) : null}
              {faultsHere ? (
                <Button variant="outline" onClick={() => setReporting(true)} className="max-md:h-11 max-md:flex-1">
                  <Wrench aria-hidden />
                  Report a fault
                </Button>
              ) : null}
              {canManage ? (
                <>
                  <Button variant="outline" onClick={() => setEditing(true)} className="max-md:h-11 max-md:flex-1">
                    <Pencil aria-hidden />
                    Change number or floor
                  </Button>
                  {/* The server refuses while a reservation holds the room for a night to come, and says so. */}
                  <Button variant="outline" onClick={() => outOfUse.mutate()} disabled={outOfUse.isPending} className="max-md:h-11 max-md:flex-1">
                    Take out of use
                  </Button>
                </>
              ) : null}
            </div>
          ) : undefined
        }
      />
      {room && canEdit ? <OutOfOrder key={`${room.id}:${fault ?? ''}`} room={room} open={closing} defaultReason={fault ?? ''} onOpenChange={setClosing} /> : null}
      {room && canEdit && faultsHere ? <ReportIssue key={room.id} room={{ id: room.id, number: room.number }} open={reporting} onOpenChange={setReporting} /> : null}
      {room && canManage ? <EditRoomDialog key={`edit:${room.id}:${room.number}:${room.floor}`} room={room} open={editing} onOpenChange={setEditing} /> : null}
    </>
  )
}

function Stays({ room, names }: { room: RoomDetailView; names: boolean }) {
  const { linkTo } = useUnit()
  if (room.stays.length === 0) return <EmptyState size="sm" title="No stays on record" description="Reservations that hold this room appear here." />
  return (
    <ul className="divide-y divide-border">
      {room.stays.map((stay) => {
        const href = linkTo('reservations', { record: stay.reservationId })
        const body = (
          <>
            <span className="min-w-0">
              <span className="block truncate text-base font-medium text-foreground">{names ? stay.guestName : stay.code}</span>
              <span className="block text-sm text-muted-foreground">{`${formatDayMonth(stay.arrival)} to ${formatDate(stay.departure)}`}</span>
            </span>
            <StatusChip tone={RESERVATION_STATUS[stay.status].tone} label={RESERVATION_STATUS[stay.status].label} />
          </>
        )
        return (
          <li key={stay.reservationId}>
            {href ? (
              <Link to={href} className="flex items-center justify-between gap-3 py-2 hover:bg-surface-muted max-md:min-h-11">
                {body}
              </Link>
            ) : (
              <div className="flex items-center justify-between gap-3 py-2">{body}</div>
            )}
          </li>
        )
      })}
    </ul>
  )
}

const outSchema = z.object({ reason: z.string().trim().min(3, 'Say why the room cannot be sold.').max(120, 'Keep it under 120 characters.') })

function OutOfOrder({ room, open, defaultReason = '', onOpenChange }: { room: RoomView; open: boolean; defaultReason?: string; onOpenChange: (open: boolean) => void }) {
  const { unitId } = useUnit()
  const queryClient = useQueryClient()
  // The reason is at most 120 characters; a fault's title is shorter.
  const form = useForm<z.infer<typeof outSchema>>({ resolver: zodResolver(outSchema), defaultValues: { reason: defaultReason.slice(0, 120) } })
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Set room ${room.number} out of order`}
      description="The room cannot be sold until it is returned to service. Reservations that hold it move to another room of the type. If one of them cannot, nothing is changed."
      submitLabel="Set out of order"
      form={form}
      onSubmit={async (values) => {
        const done = await setRoomOutOfOrder(unitId, room.id, { reason: values.reason })
        await queryClient.invalidateQueries({ queryKey: ['unit', unitId] })
        const moved = done.moved.map((move) => `${move.code} to room ${move.toRoomNumber}`)
        toast.success(moved.length === 0 ? `Room ${done.room.number} is out of order` : `Room ${done.room.number} is out of order. Moved: ${moved.join(', ')}.`)
      }}
    >
      <Field label="Reason" error={form.formState.errors.reason?.message} hint="What is wrong, in a few words: it is shown on the room.">
        {(control) => <Textarea {...control} rows={2} {...form.register('reason')} />}
      </Field>
    </FormDialog>
  )
}
