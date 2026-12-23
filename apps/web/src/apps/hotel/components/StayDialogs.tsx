import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { addDays, format, parse, startOfDay } from 'date-fns'
import { LoaderCircle } from 'lucide-react'
import { useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { z } from 'zod'

import { demoNow, formatDate, formatDateTime, formatMoney } from '@/core/format'
import { Button } from '@/design/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/design/ui/dialog'
import { Input } from '@/design/ui/input'
import { Textarea } from '@/design/ui/textarea'
import {
  checkInGuest,
  checkOutGuest,
  createHotelReservation,
  getBillToPay,
  getHotelBookingOptions,
  getHotelReservation,
  listRoomChoices,
  nightlyRateOf,
  type GuestBillView,
  type HotelBookingOptionsView,
  type HotelReservationView,
  type RoomChoiceView,
} from '@/data/repositories'
import { Facts, Field, FormDialog, SelectField, actionMessage, countOf, toNumber, useUnit, wholeNumber } from '@/modules/shared'

import { DATE_PARAM, ROOM_STATUS, dayLabel, dayOptions, guestsOf } from '../lib/labels'

import { StayMinibar } from './Minibar'
import { TakePayment } from './TakePayment'

/**
 * The dialogs of a stay: check-in, check-out, and taking a reservation or a
 * walk-in.
 *
 * Check-out reviews the guest's bill and takes the payment, as in the
 * original, with what follows from a payment being an invoice here (ADR 0025;
 * see TakePayment): the bill is paid whole, by someone who says who they are,
 * and **the payment itself ends the stay**, where the original records a
 * payment and then checks out. Added: a guest can leave without paying at the
 * desk, for a reason that is kept; the stay is then listed under Unpaid.
 */

/**
 * What a stay's dialog reads for itself when it opens is kept under this
 * name and not under the unit's (`['unit', unitId, …]`), which every write
 * drops and reads again.
 *
 * It used to be under the unit's. A dialog hides while its own data is being
 * read, so after its own check-in or payment it vanished at once, while the
 * lists were still being re-read, and closed itself a moment later through
 * the address as it had been when the dialog opened. Someone who had clicked
 * elsewhere in that moment was thrown back: after a payment, opening a
 * guest's bill ended on the Front desk again. A dialog now stays as it is
 * until its action is over and it closes.
 */
const STAY_DIALOG = 'stay-dialog'

/* ---------- Check in ---------- */

const checkInSchema = z.object({
  roomId: z.string().min(1, 'Choose a room that is ready.'),
  note: z.string().trim().max(200, 'Keep the note under 200 characters.'),
})
type CheckInValues = z.infer<typeof checkInSchema>

/** Check in (spec 8.4): confirm the details, assign a room that is ready, add a note. */
export function CheckInDialog({ reservationId, onClose }: { reservationId: string | null; onClose: () => void }) {
  const { unitId } = useUnit()
  // Read when the dialog opens and never from memory: which rooms are ready changes by the minute.
  // Under a name of the dialog's own (`STAY_DIALOG`), which no write drops: see there.
  const reservation = useQuery({
    queryKey: [STAY_DIALOG, unitId, reservationId, 'check-in', 'reservation'],
    queryFn: () => getHotelReservation(unitId, reservationId ?? ''),
    enabled: reservationId !== null,
    retry: false,
    gcTime: 0,
  })
  const choices = useQuery({
    queryKey: [STAY_DIALOG, unitId, reservationId, 'check-in', 'room-choices'],
    queryFn: () => listRoomChoices(unitId, reservationId ?? ''),
    enabled: reservationId !== null,
    retry: false,
    gcTime: 0,
  })
  if (reservationId === null) return null
  if (reservation.isError || choices.isError) return <NotFoundDialog what="reservation" onClose={onClose} />
  if (!reservation.data || !choices.data || reservation.isFetching || choices.isFetching) return null
  return <CheckInForm key={reservationId} reservation={reservation.data} choices={choices.data} onClose={onClose} />
}

function CheckInForm({ reservation, choices, onClose }: { reservation: HotelReservationView; choices: RoomChoiceView[]; onClose: () => void }) {
  const { unitId } = useUnit()
  const queryClient = useQueryClient()
  const ready = choices.filter((room) => room.ready)
  const held = choices.find((room) => room.held)
  const form = useForm<CheckInValues>({ resolver: zodResolver(checkInSchema), defaultValues: { roomId: (held?.ready ? held.id : ready[0]?.id) ?? '', note: '' } })
  const roomId = useWatch({ control: form.control, name: 'roomId' })
  const hint =
    ready.length === 0
      ? `No ${reservation.roomTypeName} is ready yet. One has to be cleaned first.`
      : held && !held.ready
        ? `Room ${held.number} was held for this guest but is ${ROOM_STATUS[held.status].label.toLowerCase()}. Another room that is ready is offered.`
        : undefined
  return (
    <FormDialog
      open
      onOpenChange={(next) => (next ? undefined : onClose())}
      title={`Check in ${reservation.guestName}`}
      description="The reservation becomes in-house and the room occupied."
      submitLabel="Check in"
      form={form}
      onSubmit={async (values) => {
        const done = await checkInGuest(unitId, reservation.id, { roomId: values.roomId, note: values.note })
        // The front desk, the rooms, the chart and the list all show it.
        await queryClient.invalidateQueries({ queryKey: ['unit', unitId] })
        toast.success(`${done.guestName} checked in to room ${done.roomNumber}`)
      }}
    >
      <Facts
        facts={[
          { label: 'Reservation', value: reservation.code },
          { label: 'Guests', value: guestsOf(reservation) },
          { label: 'Stay', value: `${formatDate(reservation.arrival)} to ${formatDate(reservation.departure)} · ${countOf(reservation.nights, 'night')}` },
          { label: 'Room type', value: reservation.roomTypeName },
          { label: 'Rate', value: `${reservation.ratePlanName} · ${formatMoney(reservation.rate)} a night with VAT` },
          ...(reservation.requests ? [{ label: 'Note', value: reservation.requests }] : []),
        ]}
      />
      <SelectField
        label="Room"
        value={roomId}
        onChange={(value) => form.setValue('roomId', value, { shouldValidate: form.formState.isSubmitted })}
        options={ready.map((room) => ({ value: room.id, label: `Room ${room.number} · floor ${room.floor} · ${ROOM_STATUS[room.status].label.toLowerCase()}${room.held ? ' · held for this guest' : ''}` }))}
        error={form.formState.errors.roomId?.message}
        hint={hint}
        placeholder="No room is ready"
      />
      <Field label="Notes" error={form.formState.errors.note?.message} hint="Optional. Kept with the stay: a late check-out agreed, an extra key.">
        {(control) => <Textarea {...control} rows={2} {...form.register('note')} />}
      </Field>
      {/* Not in the original. Check-in does not wait for the guests' particulars: the law gives a day (apps/api, ADR 0027). */}
      <p data-slot="check-in-guests" className="text-sm text-muted-foreground">
        Each guest is entered from their identity document, in the reservation, now or within a day of arrival. Until all are, the stay is listed under To register.
      </p>
    </FormDialog>
  )
}

function NotFoundDialog({ what, onClose }: { what: string; onClose: () => void }) {
  return (
    <Dialog open onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{`The ${what} was not found`}</DialogTitle>
          <DialogDescription>It may belong to another property.</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button onClick={onClose} className="max-md:h-11">
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/* ---------- Check out ---------- */

/** Check out (spec 8.4): review what the stay comes to, take the payment and close it. The room goes to housekeeping. */
export function CheckOutDialog({ reservationId, onClose }: { reservationId: string | null; onClose: () => void }) {
  const { unitId } = useUnit()
  const queryClient = useQueryClient()
  const reservation = useQuery({
    queryKey: [STAY_DIALOG, unitId, reservationId, 'check-out', 'reservation'],
    queryFn: () => getHotelReservation(unitId, reservationId ?? ''),
    enabled: reservationId !== null,
    retry: false,
    gcTime: 0,
  })
  // A venue without bill settings has no bill to show; the guest can still leave.
  const bill = useQuery({
    queryKey: [STAY_DIALOG, unitId, reservationId, 'check-out', 'bill'],
    queryFn: () => getBillToPay(unitId, reservationId ?? ''),
    enabled: reservationId !== null,
    retry: false,
    gcTime: 0,
  })
  if (reservationId === null) return null
  if (reservation.isError) return <NotFoundDialog what="reservation" onClose={onClose} />
  if (!reservation.data || reservation.isFetching || bill.isFetching) return null
  return <CheckOutReview key={reservationId} reservation={reservation.data} bill={bill.data} onClose={onClose} onBillChanged={() => void queryClient.invalidateQueries({ queryKey: [STAY_DIALOG, unitId, reservationId, 'check-out'] })} />
}

const unpaidSchema = z.object({ reason: z.string().trim().min(3, 'Say why nothing is paid at the desk.').max(200, 'Keep it under 200 characters.') })

function CheckOutReview({ reservation, bill, onClose, onBillChanged }: { reservation: HotelReservationView; bill: GuestBillView | undefined; onClose: () => void; onBillChanged: () => void }) {
  const { unitId, linkTo } = useUnit()
  const billHref = bill ? linkTo(`reservations/${reservation.id}/bill`) : null
  const queryClient = useQueryClient()
  const today = startOfDay(demoNow())
  // Something to pay: the stay ends with the payment, or with a reason for leaving without one.
  const owes = bill !== undefined && bill.balance > 0.004
  const [unpaid, setUnpaid] = useState(false)
  const reason = useForm<z.infer<typeof unpaidSchema>>({ resolver: zodResolver(unpaidSchema), defaultValues: { reason: '' } })
  const leave = useMutation({
    mutationFn: (unpaidReason?: string) => checkOutGuest(unitId, reservation.id, unpaidReason ? { unpaidReason } : {}),
    onSuccess: async (done, unpaidReason) => {
      await queryClient.invalidateQueries({ queryKey: ['unit', unitId] })
      toast.success(
        `${done.guestName} checked out. Room ${done.roomNumber} is dirty and on the housekeeping list.${unpaidReason ? ' The stay is listed under Unpaid until it is invoiced.' : ''}`,
      )
      onClose()
    },
    onError: (error) => toast.error(actionMessage(error)),
  })
  const busy = leave.isPending
  const when =
    reservation.departure.getTime() > today.getTime()
      ? `The stay was booked until ${formatDate(reservation.departure)}. Checking out now frees the room from today, and the nights stayed are charged.`
      : reservation.departure.getTime() < today.getTime()
        ? `The stay was booked until ${formatDate(reservation.departure)}.`
        : undefined

  return (
    <Dialog open onOpenChange={(next) => (next || busy ? undefined : onClose())}>
      <DialogContent data-slot="check-out" className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{`Check out ${reservation.guestName}`}</DialogTitle>
          <DialogDescription>{owes ? 'Review the bill, take the payment and close the stay. The room goes to housekeeping.' : 'Close the stay. The room goes to housekeeping.'}</DialogDescription>
        </DialogHeader>

        <div className="grid gap-4">
          <Facts
            facts={[
              { label: 'Room', value: `${reservation.roomNumber} · ${reservation.roomTypeName}` },
              { label: 'Stay', value: `${formatDate(reservation.arrival)} to ${formatDate(reservation.departure)} · ${countOf(reservation.nights, 'night')}` },
              ...(reservation.checkedInAt ? [{ label: 'Checked in', value: formatDateTime(reservation.checkedInAt) }] : []),
              { label: 'Rate', value: `${reservation.ratePlanName} · ${formatMoney(reservation.rate)} a night with VAT` },
            ]}
          />
          {when ? <p className="text-sm text-foreground">{when}</p> : null}
          {bill ? (
            <StayMinibar reservationId={reservation.id} room={{ id: reservation.roomId, number: reservation.roomNumber }} canRecord={reservation.departure.getTime() <= today.getTime()} onRecorded={onBillChanged} />
          ) : null}
          {bill ? (
            <ul className="divide-y divide-border rounded-md border border-border">
              {bill.byDepartment.map((row) => (
                <li key={row.department} className="flex items-center justify-between gap-3 px-3 py-2 text-base">
                  <span className="text-foreground">{row.department}</span>
                  <span className="text-foreground">{formatMoney(row.amount)}</span>
                </li>
              ))}
              <li className="flex items-center justify-between gap-3 px-3 py-2 text-base">
                <span className="text-muted-foreground">Paid</span>
                <span className="text-muted-foreground">{formatMoney(-bill.paid)}</span>
              </li>
              <li className="flex items-center justify-between gap-3 px-3 py-2 text-base font-semibold">
                <span className="text-foreground">Balance, with VAT</span>
                <span data-slot="bill-balance" className="text-foreground">
                  {formatMoney(bill.balance)}
                </span>
              </li>
            </ul>
          ) : null}

          {owes && bill && !unpaid ? (
            <TakePayment
              bill={bill}
              onPaid={(done) => {
                const left = done.bill.bills.filter((entry) => !entry.invoiced && entry.charges > 0)
                toast.success(
                  `Invoice ${done.payment.receiptNumber} issued for ${formatMoney(done.payment.amount)}. ${reservation.guestName} is checked out; room ${reservation.roomNumber} is dirty and on the housekeeping list.${left.length > 0 ? ` ${left.map((entry) => entry.label).join(' and ')} is still to pay: the stay is listed under Unpaid.` : ''}`,
                )
                onClose()
              }}
            />
          ) : null}
          {owes && unpaid ? (
            <form id="leave-unpaid" className="grid gap-3" onSubmit={(event) => void reason.handleSubmit((values) => leave.mutate(values.reason))(event)}>
              <Field label="Why is nothing paid at the desk?" error={reason.formState.errors.reason?.message} hint="A company's stay to be invoiced, a dispute. It is kept in the stay's history, and the stay is listed under Unpaid until it is invoiced.">
                {(control) => <Textarea {...control} rows={2} {...reason.register('reason')} />}
              </Field>
            </form>
          ) : null}
          {!owes ? (
            <p className="text-sm text-muted-foreground">{bill ? 'Nothing is left to pay. Checking out closes the stay.' : 'This property keeps no bills here, so nothing is charged by checking out.'}</p>
          ) : null}
        </div>

        <DialogFooter>
          {/* Not beside the reason: four buttons are wider than the dialog. */}
          {billHref && !unpaid ? (
            <Button asChild variant="ghost" className="max-md:h-11 sm:mr-auto">
              <Link to={billHref}>Open the bill</Link>
            </Button>
          ) : null}
          {owes ? (
            <Button variant="ghost" onClick={() => setUnpaid(!unpaid)} disabled={busy} className="max-md:h-11">
              {unpaid ? 'Back to the payment' : 'Check out without payment'}
            </Button>
          ) : null}
          <Button variant="outline" onClick={onClose} disabled={busy} className="max-md:h-11">
            Cancel
          </Button>
          {owes && unpaid ? (
            <Button type="submit" form="leave-unpaid" disabled={busy} className="max-md:h-11">
              {busy ? <LoaderCircle className="animate-spin" aria-hidden /> : null}
              Check out, unpaid
            </Button>
          ) : null}
          {!owes ? (
            <Button onClick={() => leave.mutate(undefined)} disabled={busy} className="max-md:h-11">
              {busy ? <LoaderCircle className="animate-spin" aria-hidden /> : null}
              Check out
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/* ---------- New reservation and walk-in ---------- */

const reservationSchema = z.object({
  guestName: z.string().trim().min(2, 'Enter the name of the guest.').max(60, 'Keep it under 60 characters.'),
  email: z
    .string()
    .trim()
    .max(80, 'Keep it under 80 characters.')
    .refine((value) => value === '' || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value), 'Enter an email address, or leave it empty.'),
  adults: wholeNumber(1, 6, 'Enter the number of adults, between 1 and 6.'),
  children: wholeNumber(0, 4, 'Enter the number of children, between 0 and 4.'),
  arrival: z.string().min(1, 'Choose the day of arrival.'),
  nights: z.string().min(1, 'Choose the number of nights.'),
  roomTypeId: z.string().min(1, 'Choose a room type.'),
  ratePlanId: z.string().min(1, 'Choose a rate plan.'),
  channel: z.string().min(1, 'Choose where the booking came from.'),
  requests: z.string().trim().max(160, 'Keep it under 160 characters.'),
})
type ReservationValues = z.infer<typeof reservationSchema>

const WALK_IN = 'Walk-in'
/** How far ahead a room can be booked from this form. */
const BOOKABLE_DAYS = 60

export interface NewReservationProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** A guest at the desk without a booking: tonight, and check-in follows. */
  walkIn?: boolean
  /** The day and room type the booking chart was clicked on. */
  arrival?: Date
  roomTypeId?: string
  onCreated: (reservation: HotelReservationView) => void
}

/** New reservation and walk-in (spec 8.4): dates, room type, rate plan, guest, note. A room of the type is held. */
export function NewReservationDialog(props: NewReservationProps) {
  const { unitId } = useUnit()
  const options = useQuery({ queryKey: ['unit', unitId, 'booking-options'], queryFn: () => getHotelBookingOptions(unitId), enabled: props.open })
  if (!props.open || !options.data) return null
  return <NewReservationForm key={`${props.walkIn ? 'walk-in' : 'booking'}:${props.arrival?.getTime() ?? ''}:${props.roomTypeId ?? ''}`} {...props} options={options.data} />
}

function NewReservationForm({ open, onOpenChange, walkIn, arrival, roomTypeId, onCreated, options }: NewReservationProps & { options: HotelBookingOptionsView }) {
  const { unitId } = useUnit()
  const queryClient = useQueryClient()
  // One id for this form: a second tap, or a retry after a dropped connection, is the same reservation.
  const [clientRequestId] = useState(() => crypto.randomUUID())
  const today = startOfDay(demoNow())
  const days = dayOptions(today, BOOKABLE_DAYS)
  const wanted = format(arrival && arrival >= today ? arrival : today, DATE_PARAM)
  const form = useForm<ReservationValues>({
    resolver: zodResolver(reservationSchema),
    defaultValues: {
      guestName: '',
      email: '',
      adults: '2',
      children: '0',
      arrival: days.some((day) => day.value === wanted) ? wanted : days[0].value,
      nights: walkIn ? '1' : '2',
      roomTypeId: roomTypeId ?? options.roomTypes[0]?.id ?? '',
      ratePlanId: options.ratePlans[0]?.id ?? '',
      channel: walkIn ? WALK_IN : (options.channels.find((channel) => channel !== WALK_IN) ?? ''),
      requests: '',
    },
  })
  const errors = form.formState.errors
  const [day, nights, type, plan, channel] = useWatch({ control: form.control, name: ['arrival', 'nights', 'roomTypeId', 'ratePlanId', 'channel'] })
  const chosenType = options.roomTypes.find((entry) => entry.id === type)
  const chosenPlan = options.ratePlans.find((entry) => entry.id === plan)
  // For the person at the desk. The server works the price out itself and returns it on the reservation.
  const rate = chosenType && chosenPlan ? nightlyRateOf(chosenType.rate, chosenPlan.adjustPct) : null
  const from = parse(day, DATE_PARAM, today)
  const until = addDays(from, Number(nights) || 1)
  const set = (name: keyof ReservationValues) => (value: string) => form.setValue(name, value, { shouldValidate: form.formState.isSubmitted })

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={walkIn ? 'Walk-in' : 'New reservation'}
      description={walkIn ? 'The guest is booked from tonight and a room of the type is held. Check-in follows.' : 'The reservation is confirmed and a room of the type is held for it. No deposit is taken.'}
      submitLabel={walkIn ? 'Book and check in' : 'Confirm reservation'}
      form={form}
      onSubmit={async (values) => {
        const first = parse(values.arrival, DATE_PARAM, today)
        const reservation = await createHotelReservation({
          unitId,
          clientRequestId,
          guestName: values.guestName,
          email: values.email || undefined,
          adults: toNumber(values.adults),
          children: toNumber(values.children),
          roomTypeId: values.roomTypeId,
          arrival: first,
          departure: addDays(first, Number(values.nights)),
          ratePlanId: values.ratePlanId,
          channel: values.channel,
          requests: values.requests,
        })
        // The chart, the list and the rooms all show it.
        await queryClient.invalidateQueries({ queryKey: ['unit', unitId] })
        if (!walkIn) toast.success(`Reservation ${reservation.code} confirmed, room ${reservation.roomNumber} held`)
        onCreated(reservation)
      }}
    >
      <Field label="Guest name" error={errors.guestName?.message}>
        {(control) => <Input {...control} autoComplete="off" className="max-md:h-11" {...form.register('guestName')} />}
      </Field>
      <Field label="Email" error={errors.email?.message} hint="Optional.">
        {(control) => <Input {...control} type="email" autoComplete="off" className="max-md:h-11" {...form.register('email')} />}
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Adults" error={errors.adults?.message}>
          {(control) => <Input {...control} inputMode="numeric" className="max-md:h-11" {...form.register('adults')} />}
        </Field>
        <Field label="Children" error={errors.children?.message}>
          {(control) => <Input {...control} inputMode="numeric" className="max-md:h-11" {...form.register('children')} />}
        </Field>
      </div>
      <div className="grid grid-cols-2 gap-3">
        {walkIn ? (
          <Facts facts={[{ label: 'Arrival', value: `Today, ${dayLabel(today)}` }]} />
        ) : (
          <SelectField label="Arrival" value={day} onChange={set('arrival')} options={days} error={errors.arrival?.message} />
        )}
        <SelectField label="Nights" value={nights} onChange={set('nights')} options={Array.from({ length: 14 }, (_, index) => ({ value: String(index + 1), label: countOf(index + 1, 'night') }))} error={errors.nights?.message} />
      </div>
      <SelectField
        label="Room type"
        value={type}
        onChange={set('roomTypeId')}
        options={options.roomTypes.map((entry) => ({ value: entry.id, label: `${entry.name} · sleeps ${entry.capacity} · ${formatMoney(entry.rate)}` }))}
        error={errors.roomTypeId?.message}
      />
      <SelectField
        label="Rate plan"
        value={plan}
        onChange={set('ratePlanId')}
        options={options.ratePlans.map((entry) => ({ value: entry.id, label: entry.adjustPct === 0 ? entry.name : `${entry.name} · ${entry.adjustPct > 0 ? '+' : ''}${entry.adjustPct}%` }))}
        error={errors.ratePlanId?.message}
        hint={
          chosenPlan && rate !== null
            ? `${chosenPlan.includes ? `${chosenPlan.includes}. ` : ''}${formatMoney(rate)} a night with VAT, ${formatMoney(rate * (Number(nights) || 1))} for the stay. Departure ${dayLabel(until)}.`
            : undefined
        }
      />
      {walkIn ? null : <SelectField label="Booked through" value={channel} onChange={set('channel')} options={options.channels.filter((entry) => entry !== WALK_IN).map((entry) => ({ value: entry, label: entry }))} error={errors.channel?.message} />}
      <Field label="Note" error={errors.requests?.message} hint="A late arrival, a quiet room. Optional, and it can be changed later.">
        {(control) => <Input {...control} autoComplete="off" className="max-md:h-11" {...form.register('requests')} />}
      </Field>
    </FormDialog>
  )
}
