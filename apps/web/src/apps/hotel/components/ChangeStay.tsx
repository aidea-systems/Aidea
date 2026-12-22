import { zodResolver } from '@hookform/resolvers/zod'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { addDays, differenceInCalendarDays, format, parse, startOfDay } from 'date-fns'
import { useForm, useWatch } from 'react-hook-form'
import { toast } from 'sonner'
import { z } from 'zod'

import { demoNow, formatDate, formatDayMonth, formatMoney } from '@/core/format'
import { Input } from '@/design/ui/input'
import { Textarea } from '@/design/ui/textarea'
import { SkeletonRows } from '@/design/patterns'
import { changeHotelReservationDates, changeHotelReservationTerms, correctHotelReservationGuest, getHotelBookingOptions, nightlyRateOf, type HotelReservationView } from '@/data/repositories'
import { Facts, Field, FormDialog, SelectField, countOf, toNumber, useUnit, wholeNumber } from '@/modules/shared'

import { DATE_PARAM, dayLabel, dayOptions } from '../lib/labels'

/**
 * Changing a stay: its dates, and who it is for. Neither is in the original,
 * whose reservation is made once (decided with the user; apps/api, ADR 0024,
 * "Changing a stay").
 *
 * A guest in the house stays longer or leaves earlier: only the departure
 * moves, and they keep their room or the change is refused. A reservation
 * that has not arrived moves to other nights, into another room of its type
 * when its own is held. The price of a night stays the reservation's own.
 */

/** How far ahead a stay can be moved from this form, and how long it can be made. */
const BOOKABLE_DAYS = 60
const NIGHTS_OFFERED = 30

const datesSchema = z.object({
  arrival: z.string().min(1, 'Choose the day of arrival.'),
  nights: z.string().min(1, 'Choose the number of nights.'),
})
type DatesValues = z.infer<typeof datesSchema>

export function ChangeDatesDialog({ reservation, open, onOpenChange }: { reservation: HotelReservationView; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { unitId } = useUnit()
  const queryClient = useQueryClient()
  const today = startOfDay(demoNow())
  const inHouse = reservation.status === 'in-house'
  const booked = format(reservation.arrival, DATE_PARAM)
  // The days a stay can begin on: from today, and the day it is booked for when that has passed.
  const days = [...(reservation.arrival < today ? [{ value: booked, label: dayLabel(reservation.arrival) }] : []), ...dayOptions(today, BOOKABLE_DAYS)]
  // A guest in the house leaves today at the earliest; anyone else needs a night still to stay.
  const fewestFrom = (first: Date) => Math.max(1, differenceInCalendarDays(today, first) + (inHouse ? 0 : 1))
  // A guest past their departure date starts on the shortest stay that reaches today.
  const form = useForm<DatesValues>({ resolver: zodResolver(datesSchema), defaultValues: { arrival: booked, nights: String(Math.max(reservation.nights, fewestFrom(reservation.arrival))) } })
  const arrival = parse(useWatch({ control: form.control, name: 'arrival' }), DATE_PARAM, today)
  const nights = Number(useWatch({ control: form.control, name: 'nights' }))
  const fewest = fewestFrom(arrival)
  const offered = Array.from({ length: NIGHTS_OFFERED }, (_, index) => fewest + index)
  const lengths = [...new Set([...offered, ...(reservation.nights >= fewest ? [reservation.nights] : [])])].sort((a, b) => a - b)
  const departure = addDays(arrival, nights)
  const set = (name: keyof DatesValues) => (value: string) => form.setValue(name, value, { shouldValidate: form.formState.isSubmitted })

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={inHouse ? 'Extend or shorten the stay' : 'Change the dates'}
      description={
        inHouse
          ? `The guest stays in room ${reservation.roomNumber}. If it is held by someone else for one of the nights, nothing is changed and you are told by whom.`
          : `Room ${reservation.roomNumber} is kept if it is free for the new nights; otherwise another ${reservation.roomTypeName} is held.`
      }
      submitLabel={inHouse ? 'Change the departure' : 'Change the dates'}
      form={form}
      onSubmit={async (values) => {
        const first = parse(values.arrival, DATE_PARAM, today)
        const last = addDays(first, Number(values.nights))
        const changed = await changeHotelReservationDates(unitId, reservation.id, { ...(inHouse ? {} : { arrival: first }), departure: last })
        // The chart, the lists, the rooms and the bill all follow.
        await queryClient.invalidateQueries({ queryKey: ['unit', unitId] })
        const stay = `${formatDayMonth(changed.reservation.arrival)} to ${formatDate(changed.reservation.departure)}`
        toast.success(changed.movedFromRoom ? `${changed.reservation.code}: ${stay}, moved from room ${changed.movedFromRoom} to room ${changed.reservation.roomNumber}` : `${changed.reservation.code}: ${stay}, room ${changed.reservation.roomNumber}`)
      }}
    >
      <div className="grid grid-cols-2 gap-3">
        {inHouse ? <Facts facts={[{ label: 'Arrived', value: dayLabel(reservation.arrival) }]} /> : <SelectField label="Arrival" value={format(arrival, DATE_PARAM)} onChange={set('arrival')} options={days} error={form.formState.errors.arrival?.message} />}
        <SelectField label="Nights" value={String(nights)} onChange={set('nights')} options={lengths.map((length) => ({ value: String(length), label: countOf(length, 'night') }))} error={form.formState.errors.nights?.message} />
      </div>
      <Facts
        facts={[
          { label: 'Departure', value: dayLabel(departure) },
          { label: 'Room nights', value: `${countOf(nights, 'night')} at ${formatMoney(reservation.rate)} = ${formatMoney(reservation.rate * nights)} with VAT` },
        ]}
      />
      <p className="text-sm text-muted-foreground">The price of a night stays the one the reservation was made at. The tourist tax follows the nights.</p>
    </FormDialog>
  )
}

const guestSchema = z.object({
  guestName: z.string().trim().min(2, 'Enter the name of the guest.').max(120, 'Keep it under 120 characters.'),
  email: z
    .string()
    .trim()
    .max(80, 'Keep it under 80 characters.')
    .refine((value) => value === '' || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value), 'Enter an email address, or leave it empty.'),
  phone: z
    .string()
    .trim()
    .max(40, 'Keep it under 40 characters.')
    .refine((value) => value === '' || value.length >= 3, 'Enter a phone number, or leave it empty.'),
  adults: wholeNumber(1, 20, 'Enter the number of adults, at least 1.'),
  children: wholeNumber(0, 20, 'Enter the number of children, or 0.'),
  note: z.string().trim().max(500, 'Keep the note under 500 characters.'),
})
type GuestValues = z.infer<typeof guestSchema>

export function EditGuestDialog({ reservation, open, onOpenChange }: { reservation: HotelReservationView; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { unitId } = useUnit()
  const queryClient = useQueryClient()
  const form = useForm<GuestValues>({
    resolver: zodResolver(guestSchema),
    defaultValues: { guestName: reservation.guestName, email: reservation.guestEmail ?? '', phone: reservation.guestPhone ?? '', adults: String(reservation.adults), children: String(reservation.children), note: reservation.requests ?? '' },
  })
  const errors = form.formState.errors
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Edit the guest and the note"
      description="The name and contact on the reservation, how many people stay, and the note. The history keeps that they were changed, not what they said."
      submitLabel="Save"
      form={form}
      onSubmit={async (values) => {
        const adults = toNumber(values.adults)
        const children = toNumber(values.children)
        // Only what was changed goes to the server.
        const corrected = await correctHotelReservationGuest(unitId, reservation.id, {
          ...(values.guestName === reservation.guestName ? {} : { guestName: values.guestName }),
          ...(values.email === (reservation.guestEmail ?? '') ? {} : { guestEmail: values.email }),
          ...(values.phone === (reservation.guestPhone ?? '') ? {} : { guestPhone: values.phone }),
          ...(adults === reservation.adults ? {} : { adults }),
          ...(children === reservation.children ? {} : { children }),
          ...(values.note === (reservation.requests ?? '') ? {} : { note: values.note }),
        })
        // The lists and the bill (its tourist tax) follow.
        await queryClient.invalidateQueries({ queryKey: ['unit', unitId] })
        toast.success(`${corrected.code}: ${corrected.guestName}, saved`)
      }}
    >
      <Field label="Guest name" error={errors.guestName?.message}>
        {(control) => <Input {...control} autoComplete="off" className="max-md:h-11" {...form.register('guestName')} />}
      </Field>
      <Field label="Email" error={errors.email?.message} hint="Optional.">
        {(control) => <Input {...control} type="email" autoComplete="off" className="max-md:h-11" {...form.register('email')} />}
      </Field>
      <Field label="Phone" error={errors.phone?.message} hint="Optional.">
        {(control) => <Input {...control} type="tel" autoComplete="off" className="max-md:h-11" {...form.register('phone')} />}
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Adults" error={errors.adults?.message}>
          {(control) => <Input {...control} inputMode="numeric" className="max-md:h-11" {...form.register('adults')} />}
        </Field>
        <Field label="Children" error={errors.children?.message}>
          {(control) => <Input {...control} inputMode="numeric" className="max-md:h-11" {...form.register('children')} />}
        </Field>
      </div>
      <p className="text-sm text-muted-foreground">The room type sleeps a fixed number, and the count cannot go below the guests already entered on the stay.</p>
      <Field label="Note" error={errors.note?.message} hint="For the reception: a late arrival, a quiet room. Something a department has to do is a request, added under Requests.">
        {(control) => <Textarea {...control} rows={3} {...form.register('note')} />}
      </Field>
    </FormDialog>
  )
}

const termsSchema = z.object({
  roomTypeId: z.string().min(1, 'Choose a room type.'),
  ratePlanId: z.string().min(1, 'Choose a rate plan.'),
  price: z.enum(['keep', 'new']),
})
type TermsValues = z.infer<typeof termsSchema>

/**
 * "Change room type": the room type, the rate plan and the price of a
 * reservation that has not arrived. An upgrade at the desk before check-in,
 * a booking changed by phone. Not in the original, whose reservation is made
 * once (decided with the user; ADR 0024, "Changing a stay").
 *
 * No price is typed. The stay keeps its price, which is the upgrade free of
 * charge, or takes the one a new booking of the type and plan would get; the
 * form shows it worked out the way the server will, and the server's answer
 * is what is kept. A room of the new type is held for every night, or
 * nothing changes.
 */
export function ChangeRoomTypeDialog({ reservation, open, onOpenChange }: { reservation: HotelReservationView; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { unitId } = useUnit()
  const queryClient = useQueryClient()
  const options = useQuery({ queryKey: ['unit', unitId, 'booking-options'], queryFn: () => getHotelBookingOptions(unitId) })
  const form = useForm<TermsValues>({ resolver: zodResolver(termsSchema), defaultValues: { roomTypeId: reservation.roomTypeId, ratePlanId: reservation.ratePlanId, price: 'keep' } })
  const [roomTypeId, ratePlanId, price] = useWatch({ control: form.control, name: ['roomTypeId', 'ratePlanId', 'price'] })
  const set = (name: keyof TermsValues) => (value: string) => form.setValue(name, value as never, { shouldValidate: form.formState.isSubmitted })

  const people = reservation.adults + reservation.children
  // The types these people fit in. What the reservation has is always among them, also when it is no longer offered.
  const fitting = (options.data?.roomTypes ?? []).filter((type) => type.capacity >= people)
  const types = fitting.some((type) => type.id === reservation.roomTypeId) ? fitting.map((type) => ({ value: type.id, label: `${type.name} · sleeps ${type.capacity}` })) : [{ value: reservation.roomTypeId, label: reservation.roomTypeName }, ...fitting.map((type) => ({ value: type.id, label: `${type.name} · sleeps ${type.capacity}` }))]
  const offered = (options.data?.ratePlans ?? []).map((plan) => ({ value: plan.id, label: plan.name }))
  const plans = offered.some((plan) => plan.value === reservation.ratePlanId) ? offered : [{ value: reservation.ratePlanId, label: reservation.ratePlanName }, ...offered]

  const type = options.data?.roomTypes.find((entry) => entry.id === roomTypeId)
  const plan = options.data?.ratePlans.find((entry) => entry.id === ratePlanId)
  // What a new booking of this type and plan costs a night today; unknown for a type or plan no longer offered.
  const listed = type && plan ? nightlyRateOf(type.rate, plan.adjustPct) : undefined
  const perNight = price === 'new' && listed !== undefined ? listed : reservation.rate

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Change the room type"
      description="For a reservation that has not arrived. A room of the new type is held for every night of the stay; if none is free, nothing changes."
      submitLabel="Change"
      form={form}
      onSubmit={async (values) => {
        // Only what was changed goes to the server; the price is always said.
        const changed = await changeHotelReservationTerms(unitId, reservation.id, {
          price: values.price,
          ...(values.roomTypeId === reservation.roomTypeId ? {} : { roomTypeId: values.roomTypeId }),
          ...(values.ratePlanId === reservation.ratePlanId ? {} : { ratePlanId: values.ratePlanId }),
        })
        // The chart, the lists and the rooms all follow.
        await queryClient.invalidateQueries({ queryKey: ['unit', unitId] })
        const now = changed.reservation
        const said = `${now.code}: ${now.roomTypeName}, ${now.ratePlanName}, ${formatMoney(now.rate)} a night`
        toast.success(changed.movedFromRoom ? `${said}; moved from room ${changed.movedFromRoom} to room ${now.roomNumber}` : `${said}; room ${now.roomNumber}`)
      }}
    >
      {options.data ? (
        // Only once the lists are here: a list opened while it loads would stay empty.
        <>
          <SelectField label="Room type" value={roomTypeId} onChange={set('roomTypeId')} options={types} error={form.formState.errors.roomTypeId?.message} hint={`For ${countOf(people, 'person', 'people')}: a type that sleeps fewer is not offered.`} />
          <SelectField label="Rate plan" value={ratePlanId} onChange={set('ratePlanId')} options={plans} error={form.formState.errors.ratePlanId?.message} />
          <SelectField
            label="Price"
            value={price}
            onChange={set('price')}
            options={[
              { value: 'keep', label: `Keep the stay's price: ${formatMoney(reservation.rate)} a night` },
              { value: 'new', label: listed === undefined ? 'Charge the price of the type and plan' : `Charge the price of the type and plan: ${formatMoney(listed)} a night` },
            ]}
            hint="No price is typed: the stay keeps its own, or takes what a new booking would get today."
          />
          <Facts facts={[{ label: 'Room nights', value: `${countOf(reservation.nights, 'night')} at ${formatMoney(perNight)} = ${formatMoney(perNight * reservation.nights)} with VAT` }]} />
        </>
      ) : options.isError ? (
        <p role="alert" className="text-sm text-bad">
          The room types and rate plans could not be loaded. Close the form and open it again.
        </p>
      ) : (
        <SkeletonRows rows={3} />
      )}
    </FormDialog>
  )
}
