import { useQuery } from '@tanstack/react-query'
import { format } from 'date-fns'
import { MessageSquareText, UserPlus } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'

import { demoNow, formatDate, formatDateTime, formatDayMonth, formatMoney, formatNumber, formatPercent } from '@/core/format'
import { DataTable, KpiCard, PageHeader, StatusChip, type DataTableColumn } from '@/design/patterns'
import { Button } from '@/design/ui/button'
import { getFrontDesk, listFoundItems, listHandovers, listStaysToRegister, listUnpaidStays, unreadHandoversOf, type HotelReservationView, type StayToRegisterView, type UnpaidStayView } from '@/data/repositories'
import { ModuleTabs, countOf, define, loadError, statusOf, useRecordParam, useUnit } from '@/modules/shared'

import { LostFound } from '../components/LostFound'
import { CheckInDialog, CheckOutDialog, NewReservationDialog } from '../components/StayDialogs'
import { RESERVATION_STATUS, guestsOf } from '../lib/labels'

const SOURCE = 'Reservations, check-ins and check-outs entered here'
const ROOMS_SOURCE = 'Room status kept by the front desk'
/** How often the handover line is read again, so that a note a colleague wrote shows without a reload. */
const HANDOVER_REFRESH_MS = 10_000

/**
 * Front desk (spec 8.4): who arrives, who is in the house and who leaves today.
 * Check in assigns a room that is ready; check out closes the stay and leaves
 * the room to be cleaned. A walk-in is booked and checked in in one go.
 *
 * The original also shows when each arrival is expected and what each guest
 * owes. Nobody enters an expected time, so it is not on the screen; what a
 * guest owes is on the guest's bill, which is linked, and is worked out there
 * and not here for every guest at once.
 *
 * Added: the Unpaid tab. A guest can leave without paying at the desk, for a
 * reason (a company's stay, a dispute); one of two bills can be paid and the
 * other not; a charge can be added after the guest has left; and an invoice
 * can be cancelled. Such a stay is listed here until it is invoiced, so that
 * it is not forgotten.
 *
 * Added: the Lost and found tab, which in the original only housekeeping's
 * supervisors have. The reception answers the phone (ADR 0024, "Lost and
 * found").
 *
 * A guest who was due on an earlier day and has not come stays among the
 * arrivals, and one who has stayed past the departure date stays among the
 * departures, until someone at the desk says otherwise.
 *
 * Added, and not the original's (ADR 0028, "Handover notes"): a line that
 * says how many of the front office's handover notes nobody has read yet,
 * and opens them. A shift starts here, and Tasks is a click away from where
 * a receptionist looks.
 */
export function FrontDesk() {
  const { unitId, unitName, labelOf, linkTo, may } = useUnit()
  const [checkIn, setCheckIn] = useRecordParam('checkin')
  const [checkOut, setCheckOut] = useRecordParam('checkout')
  const [walkIn, setWalkIn] = useState(false)
  const desk = useQuery({ queryKey: ['unit', unitId, 'front-desk'], queryFn: () => getFrontDesk(unitId) })
  const unpaid = useQuery({ queryKey: ['unit', unitId, 'unpaid-stays'], queryFn: () => listUnpaidStays(unitId) })
  const toRegister = useQuery({ queryKey: ['unit', unitId, 'stays-to-register'], queryFn: () => listStaysToRegister(unitId) })
  // The same read as the tab's own list.
  const foundItems = useQuery({ queryKey: ['unit', unitId, 'found-items'], queryFn: () => listFoundItems(unitId) })
  // Only for a reader who has Tasks, where the notes are, and only where tasks are switched on.
  const handoverHref = linkTo('tasks', { tab: 'handover' })
  const handovers = useQuery({ queryKey: ['unit', unitId, 'handovers'], queryFn: () => listHandovers(unitId), enabled: handoverHref !== null, refetchInterval: HANDOVER_REFRESH_MS })
  const unreadHandovers = handovers.data ? unreadHandoversOf(handovers.data, 'front-office').length : 0
  const view = desk.data
  const now = demoNow()
  const canEdit = may('edit', 'front-desk')
  const canBook = may('create', 'front-desk')
  const kpi = { status: statusOf(desk), error: loadError('The front desk', desk) }
  const today = view?.date.getTime() ?? 0
  const billOf = (reservation: HotelReservationView) => linkTo(`reservations/${reservation.id}/bill`)

  const guest = (reservation: HotelReservationView) => (
    <span className="block min-w-0">
      <span className="block truncate font-medium text-foreground">{reservation.guestName}</span>
      <span className="block truncate text-sm text-muted-foreground">{[reservation.code, guestsOf(reservation), reservation.requests].filter(Boolean).join(' · ')}</span>
    </span>
  )
  const room = (reservation: HotelReservationView) => (
    <span className="block min-w-0">
      <span className="block font-medium text-foreground">{`Room ${reservation.roomNumber}`}</span>
      <span className="block truncate text-sm text-muted-foreground">{reservation.roomTypeName}</span>
    </span>
  )

  const arrivalColumns: DataTableColumn<HotelReservationView>[] = [
    { id: 'guest', header: 'Guest', sortValue: (entry) => entry.guestName, cell: guest },
    { id: 'room', header: 'Room', hideOnPhone: true, sortValue: (entry) => entry.roomNumber, cell: room },
    {
      id: 'due',
      header: 'Due',
      hideOnPhone: true,
      sortValue: (entry) => entry.arrival,
      cell: (entry) => (entry.arrival.getTime() < today ? <StatusChip tone="warn" label={`Since ${formatDayMonth(entry.arrival)}`} /> : 'Today'),
    },
    { id: 'nights', header: 'Nights', align: 'right', hideOnPhone: true, sortValue: (entry) => entry.nights, cell: (entry) => entry.nights },
    { id: 'status', header: 'Status', hideOnPhone: true, sortValue: (entry) => entry.status, cell: (entry) => <StatusChip tone={RESERVATION_STATUS[entry.status].tone} label={RESERVATION_STATUS[entry.status].label} /> },
    ...(canEdit
      ? [
          {
            id: 'action',
            header: 'Action',
            align: 'right' as const,
            cell: (entry: HotelReservationView) => (
              <Button
                size="sm"
                onClick={(event) => {
                  event.stopPropagation()
                  setCheckIn(entry.id)
                }}
                className="max-md:h-11"
              >
                Check in
              </Button>
            ),
          },
        ]
      : []),
  ]

  const leaves = (entry: HotelReservationView) =>
    entry.departure.getTime() < today ? (
      <StatusChip tone="warn" label={`Was due ${formatDayMonth(entry.departure)}`} />
    ) : entry.departure.getTime() === today ? (
      <StatusChip tone="accent" label="Today" />
    ) : (
      formatDayMonth(entry.departure)
    )

  const inHouseColumns: DataTableColumn<HotelReservationView>[] = [
    { id: 'room', header: 'Room', sortValue: (entry) => entry.roomNumber, cell: room },
    { id: 'guest', header: 'Guest', sortValue: (entry) => entry.guestName, cell: guest },
    { id: 'arrival', header: 'Arrived', hideOnPhone: true, sortValue: (entry) => entry.checkedInAt ?? entry.arrival, cell: (entry) => formatDayMonth(entry.checkedInAt ?? entry.arrival) },
    { id: 'departure', header: 'Leaves', sortValue: (entry) => entry.departure, cell: leaves },
    {
      id: 'action',
      header: 'Open',
      align: 'right',
      hideOnPhone: true,
      cell: (entry) => {
        const href = billOf(entry)
        return href ? (
          <Link to={href} onClick={(event) => event.stopPropagation()} className="text-sm font-medium text-primary hover:underline">
            Guest bill
          </Link>
        ) : null
      },
    },
  ]

  const departureColumns: DataTableColumn<HotelReservationView>[] = [
    { id: 'room', header: 'Room', sortValue: (entry) => entry.roomNumber, cell: room },
    { id: 'guest', header: 'Guest', sortValue: (entry) => entry.guestName, cell: guest },
    { id: 'nights', header: 'Nights', align: 'right', hideOnPhone: true, sortValue: (entry) => entry.nights, cell: (entry) => entry.nights },
    { id: 'departure', header: 'Due out', hideOnPhone: true, sortValue: (entry) => entry.departure, cell: leaves },
    ...(canEdit
      ? [
          {
            id: 'action',
            header: 'Action',
            align: 'right' as const,
            cell: (entry: HotelReservationView) => (
              <Button
                size="sm"
                onClick={(event) => {
                  event.stopPropagation()
                  setCheckOut(entry.id)
                }}
                className="max-md:h-11"
              >
                Check out
              </Button>
            ),
          },
        ]
      : []),
  ]

  const search = (entry: HotelReservationView) => `${entry.guestName} ${entry.code} ${entry.roomNumber} ${entry.roomTypeName}`

  const unpaidColumns: DataTableColumn<UnpaidStayView>[] = [
    { id: 'guest', header: 'Guest', sortValue: (entry) => entry.reservation.guestName, cell: (entry) => guest(entry.reservation) },
    // When the guest left; a stay marked before that was recorded has only the moment it was marked.
    { id: 'left', header: 'Left', hideOnPhone: true, sortValue: (entry) => entry.reservation.checkedOutAt ?? entry.leftAt, cell: (entry) => formatDateTime(entry.reservation.checkedOutAt ?? entry.leftAt) },
    {
      id: 'reason',
      header: 'Why',
      hideOnPhone: true,
      cell: (entry) => (
        <span className="text-muted-foreground">
          {entry.cancelledInvoice ? `Invoice ${entry.cancelledInvoice} cancelled${entry.reason ? `: ${entry.reason}` : ''}` : (entry.reason ?? `${entry.bills.join(' and ')} is still to pay`)}
        </span>
      ),
    },
    { id: 'owed', header: 'To invoice', align: 'right', sortValue: (entry) => entry.owed, cell: (entry) => formatMoney(entry.owed) },
    {
      id: 'action',
      header: 'Open',
      align: 'right',
      cell: (entry) => {
        const href = billOf(entry.reservation)
        return href ? (
          <Link to={href} className="text-sm font-medium text-primary hover:underline">
            Guest bill
          </Link>
        ) : null
      },
    },
  ]

  const toRegisterColumns: DataTableColumn<StayToRegisterView>[] = [
    {
      id: 'guest',
      header: 'Stay',
      sortValue: (entry) => entry.guestName,
      cell: (entry) => (
        <span className="block min-w-0">
          <span className="block truncate font-medium text-foreground">{entry.guestName}</span>
          <span className="block truncate text-sm text-muted-foreground">
            {entry.code} · room {entry.roomNumber}
          </span>
        </span>
      ),
    },
    // The day the law gives runs from here.
    { id: 'since', header: 'Checked in', hideOnPhone: true, sortValue: (entry) => entry.checkedInAt ?? 0, cell: (entry) => (entry.checkedInAt ? formatDateTime(entry.checkedInAt) : '—') },
    { id: 'where', header: 'Now', hideOnPhone: true, cell: (entry) => <span className="text-muted-foreground">{entry.inHouse ? 'In the house' : 'Checked out'}</span> },
    { id: 'entered', header: 'Guests entered', align: 'right', sortValue: (entry) => entry.missing, cell: (entry) => `${entry.entered} of ${entry.expected}` },
    // Not reported: due and not accepted by the register (simulated while eVisitor is not connected).
    { id: 'reports', header: 'Not reported', align: 'right', hideOnPhone: true, sortValue: (entry) => entry.pendingReports, cell: (entry) => (entry.pendingReports === 0 ? '—' : String(entry.pendingReports)) },
    {
      id: 'action',
      header: 'Open',
      align: 'right',
      cell: (entry) => (
        <Link to={`${linkTo('reservations')}?record=${entry.reservationId}`} className="text-sm font-medium text-primary hover:underline">
          {entry.missing > 0 ? 'Enter guests' : 'Open guests'}
        </Link>
      ),
    },
  ]

  return (
    <div data-slot="front-desk" className="space-y-6">
      <PageHeader
        title={labelOf('front-desk', 'Front desk')}
        context={`${unitName} · ${format(view?.date ?? now, 'EEEE')} ${formatDate(view?.date ?? now)}`}
        primaryAction={
          canBook ? (
            <Button onClick={() => setWalkIn(true)} className="max-md:h-11">
              <UserPlus aria-hidden />
              Walk-in
            </Button>
          ) : undefined
        }
      />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard
          label="Arrivals to check in"
          value={view ? formatNumber(view.counts.arrivalsDue) : undefined}
          {...kpi}
          definition={define('Reservations that are due and have not checked in yet: today\'s, and any from an earlier day whose guest has not come.', SOURCE, now, 'Cancelled reservations and no-shows are left out.')}
          footer={view ? <p className="text-sm text-muted-foreground">{`${view.counts.arrived} checked in today`}</p> : undefined}
        />
        <KpiCard
          label="Departures to check out"
          value={view ? formatNumber(view.counts.departuresDue) : undefined}
          {...kpi}
          definition={define('Guests in the house whose stay ends today, or ended earlier.', SOURCE, now, 'A guest who has checked out is no longer counted.')}
          footer={view ? <p className="text-sm text-muted-foreground">{`${view.counts.departed} checked out today`}</p> : undefined}
        />
        <KpiCard
          label="In house"
          value={view ? formatNumber(view.counts.inHouse) : undefined}
          {...kpi}
          definition={define('Stays that are checked in and not yet checked out, one for each occupied room.', SOURCE, now, 'As of now.')}
          footer={view ? <p className="text-sm text-muted-foreground">{`${formatPercent(view.rooms.occupancy)} of ${view.rooms.total - view.rooms.outOfOrder} rooms occupied now`}</p> : undefined}
        />
        <KpiCard
          label="Rooms ready"
          value={view ? formatNumber(view.counts.roomsReady) : undefined}
          {...kpi}
          definition={define('Rooms that are clean or inspected and have no guest in them: a guest can be checked in now.', ROOMS_SOURCE, now, 'A room held for a later arrival is counted too.')}
          footer={view && view.rooms.outOfOrder > 0 ? <p className="text-sm text-muted-foreground">{`${countOf(view.rooms.outOfOrder, 'room')} out of order`}</p> : undefined}
        />
      </div>

      {handoverHref && unreadHandovers > 0 ? (
        <Link to={handoverHref} data-slot="handover-line" className="flex items-center justify-between gap-3 rounded-lg border border-border bg-surface px-4 py-3 text-base text-foreground hover:bg-surface-muted max-md:min-h-11">
          <span className="flex min-w-0 items-center gap-2">
            <MessageSquareText aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            <span>{`${countOf(unreadHandovers, 'handover note')} from the last shift not read yet`}</span>
          </span>
          <span className="shrink-0 font-medium underline underline-offset-4">Read</span>
        </Link>
      ) : null}

      <ModuleTabs
        label="Front desk views"
        tabs={[
          {
            id: 'arrivals',
            label: 'Arrivals',
            count: view?.arrivals.length,
            content: (
              <DataTable
                label="Arrivals of today"
                rows={view?.arrivals ?? []}
                columns={arrivalColumns}
                getRowId={(entry) => entry.id}
                searchText={search}
                searchPlaceholder="Search arrivals"
                pageSize={12}
                onRowClick={canEdit ? (entry) => setCheckIn(entry.id) : undefined}
                status={statusOf(desk)}
                error={loadError('The arrivals', desk)}
                empty={{ title: 'Every arrival of today is checked in', description: 'A reservation that arrives today appears here until the guest is checked in.' }}
              />
            ),
          },
          {
            id: 'in-house',
            label: 'In house',
            count: view?.inHouse.length,
            content: (
              <DataTable
                label="Guests in the house"
                rows={view?.inHouse ?? []}
                columns={inHouseColumns}
                getRowId={(entry) => entry.id}
                searchText={search}
                searchPlaceholder="Search guests in the house"
                pageSize={12}
                status={statusOf(desk)}
                error={loadError('The guests in the house', desk)}
                empty={{ title: 'Nobody is in the house', description: 'A guest appears here from check-in to check-out.' }}
              />
            ),
          },
          {
            id: 'departures',
            label: 'Departures',
            count: view?.departures.length,
            content: (
              <DataTable
                label="Departures of today"
                rows={view?.departures ?? []}
                columns={departureColumns}
                getRowId={(entry) => entry.id}
                searchText={search}
                searchPlaceholder="Search departures"
                pageSize={12}
                onRowClick={canEdit ? (entry) => setCheckOut(entry.id) : undefined}
                status={statusOf(desk)}
                error={loadError('The departures', desk)}
                empty={{ title: 'Every departure of today is checked out', description: 'A guest whose stay ends today appears here until check-out.' }}
              />
            ),
          },
          {
            // Not in the original: the stays whose guests are not all entered yet (apps/api, ADR 0027).
            id: 'to-register',
            label: 'To register',
            count: toRegister.data?.length,
            content: (
              <DataTable
                label="Stays whose guests are not all entered or reported"
                rows={toRegister.data ?? []}
                columns={toRegisterColumns}
                getRowId={(entry) => entry.reservationId}
                searchText={(entry) => `${entry.guestName} ${entry.code} ${entry.roomNumber}`}
                searchPlaceholder="Search stays to register"
                pageSize={12}
                status={statusOf(toRegister)}
                error={loadError('The stays to register', toRegister)}
                empty={{ title: 'Every guest in the house is entered and reported', description: 'A stay appears here from check-in until as many guests are entered as were booked and each is reported. The law gives a day from arrival and from departure.' }}
              />
            ),
          },
          {
            id: 'unpaid',
            label: 'Unpaid',
            count: unpaid.data?.length,
            content: (
              <DataTable
                label="Stays that ended with something still to invoice"
                rows={unpaid.data ?? []}
                columns={unpaidColumns}
                getRowId={(entry) => entry.reservation.id}
                searchText={(entry) => `${search(entry.reservation)} ${entry.reason ?? ''}`}
                searchPlaceholder="Search unpaid stays"
                pageSize={12}
                status={statusOf(unpaid)}
                error={loadError('The unpaid stays', unpaid)}
                empty={{ title: 'Every stay that ended is paid', description: 'A guest who leaves without paying at the desk, or with one of two bills open, appears here until the bill is invoiced.' }}
              />
            ),
          },
          { id: 'lost-found', label: 'Lost and found', count: foundItems.data?.filter((item) => item.status === 'stored').length, content: <LostFound canEdit={canEdit} /> },
        ]}
      />

      {canEdit ? <CheckInDialog reservationId={checkIn} onClose={() => setCheckIn(null)} /> : null}
      {canEdit ? <CheckOutDialog reservationId={checkOut} onClose={() => setCheckOut(null)} /> : null}
      {canBook ? (
        <NewReservationDialog
          open={walkIn}
          walkIn
          onOpenChange={setWalkIn}
          onCreated={(reservation) => {
            setWalkIn(false)
            setCheckIn(reservation.id)
          }}
        />
      ) : null}
    </div>
  )
}
