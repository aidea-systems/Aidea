import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Pencil, Plus } from 'lucide-react'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { toast } from 'sonner'
import { z } from 'zod'

import { formatMoney } from '@/core/format'
import { EmptyState, ErrorState, LoadingRegion, SkeletonRows, StatusChip } from '@/design/patterns'
import { Button } from '@/design/ui/button'
import { Input } from '@/design/ui/input'
import { addRoomType, changeRoomType, setRoomTypeActive, type RoomTypeFields, type RoomTypeSetupView } from '@/data/repositories'
import { Field, FormDialog, actionMessage, countOf, toNumber, useUnit, wholeNumber } from '@/modules/shared'

import { MONEY_TYPED, useHotelSetup } from '../lib/setup'

/**
 * The hotel's room types with their prices: a tab of Rooms for whoever runs
 * the hotel. Not in the original, whose rooms and prices are generated
 * (decided with the user).
 *
 * A type is added, changed, and switched off or back on; nothing is deleted.
 * The price is for a room for a night with VAT in it, and is the price of
 * bookings made from now on: a reservation keeps the price it was made at,
 * and the form says so. The server refuses to switch a type off while one of
 * its rooms is in use.
 */
export function RoomTypes() {
  const { unitId } = useUnit()
  const queryClient = useQueryClient()
  const setup = useHotelSetup()
  const [form, setForm] = useState<{ type?: RoomTypeSetupView } | null>(null)
  // The booking form, the chart and the rooms all read the types.
  const changed = () => queryClient.invalidateQueries({ queryKey: ['unit', unitId] })

  const switched = useMutation({
    mutationFn: (type: RoomTypeSetupView) => setRoomTypeActive(unitId, type.id, !type.active),
    onSuccess: async (_done, type) => {
      await changed()
      toast.success(type.active ? `“${type.name}” is switched off. New bookings are no longer offered it.` : `“${type.name}” is offered to new bookings again`)
    },
    onError: (error) => toast.error(actionMessage(error)),
  })

  const add = (
    <Button onClick={() => setForm({})} className="max-md:h-11">
      <Plus aria-hidden />
      Add room type
    </Button>
  )

  if (setup.isPending) {
    return (
      <LoadingRegion label="Loading room types" className="rounded-lg border border-border bg-surface">
        <SkeletonRows rows={4} />
      </LoadingRegion>
    )
  }
  if (setup.isError || !setup.data) return <ErrorState title="The room types could not be loaded" message="Nothing was lost. Try again." onRetry={() => void setup.refetch()} />

  const { roomTypes, currency, nextOrder } = setup.data
  const offered = roomTypes.filter((type) => type.active)
  const off = roomTypes.filter((type) => !type.active)
  const dialog = form ? <RoomTypeDialog key={form.type?.id ?? 'new'} type={form.type} currency={currency} order={nextOrder.roomType} onClose={() => setForm(null)} onSaved={changed} /> : null

  if (roomTypes.length === 0) {
    return (
      <>
        <EmptyState title="No room types yet" description="A room type is a kind of room with one price a night, such as a standard double. Add the types first, then the rooms of each." action={add} />
        {dialog}
      </>
    )
  }

  const row = (type: RoomTypeSetupView) => (
    <li key={type.id} data-slot="room-type" data-active={type.active} className="flex flex-wrap items-center justify-between gap-3 p-4">
      <div className="min-w-0">
        <p className={type.active ? 'font-medium text-foreground' : 'font-medium text-muted-foreground'}>{type.name}</p>
        <p className="text-sm text-muted-foreground">
          Sleeps {type.capacity} · {formatMoney(type.rate)} a night with VAT · {countOf(type.rooms, 'room')}
          {type.roomsOff > 0 ? ` and ${type.roomsOff} out of use` : ''}
        </p>
      </div>
      <div className="flex items-center gap-2">
        {type.active ? (
          <Button variant="outline" size="sm" onClick={() => setForm({ type })} className="max-md:h-11">
            <Pencil aria-hidden />
            Change
          </Button>
        ) : (
          <StatusChip tone="neutral" label="Switched off" />
        )}
        <Button variant="outline" size="sm" disabled={switched.isPending} onClick={() => switched.mutate(type)} className="max-md:h-11">
          {type.active ? 'Switch off' : 'Switch on'}
        </Button>
      </div>
    </li>
  )

  return (
    <div data-slot="room-types" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">What a booking chooses from. A price is for the room for a night and has VAT in it; the tourist tax is added on the bill.</p>
        {add}
      </div>
      {offered.length > 0 ? (
        <ul aria-label="Room types on offer" className="divide-y divide-border rounded-lg border border-border bg-surface">
          {offered.map(row)}
        </ul>
      ) : (
        <p className="rounded-lg border border-border bg-surface p-4 text-sm text-muted-foreground">Every room type is switched off, so nothing can be booked.</p>
      )}
      {off.length > 0 ? (
        <section className="space-y-2">
          <h3 className="text-sm font-semibold text-foreground">Switched off</h3>
          <ul aria-label="Room types switched off" className="divide-y divide-border rounded-lg border border-border bg-surface">
            {off.map(row)}
          </ul>
        </section>
      ) : null}
      {dialog}
    </div>
  )
}

const typeSchema = z.object({
  name: z.string().trim().min(1, 'Name the room type.').max(80, 'Keep it under 80 characters.'),
  capacity: wholeNumber(1, 20, 'A room sleeps between 1 and 20 people.'),
  rate: z.string().trim().regex(MONEY_TYPED, 'Enter the price as an amount, such as 118 or 118.50.'),
})
type TypeValues = z.infer<typeof typeSchema>

/** Adds a room type, or changes the one given. Mounted while it is open. */
function RoomTypeDialog({ type, currency, order, onClose, onSaved }: { type?: RoomTypeSetupView; currency: string; order: number; onClose: () => void; onSaved: () => Promise<unknown> }) {
  const { unitId } = useUnit()
  const form = useForm<TypeValues>({
    resolver: zodResolver(typeSchema),
    defaultValues: type ? { name: type.name, capacity: String(type.capacity), rate: type.rate.toFixed(2) } : { name: '', capacity: '2', rate: '' },
  })
  const errors = form.formState.errors

  return (
    <FormDialog
      open
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
      title={type ? 'Change room type' : 'Add room type'}
      description={type ? 'A new price is for bookings made from now on. Reservations keep the price they were made at.' : 'New bookings are offered it at once, at the end of the list. It can be booked when it has a room: add its rooms on the Rooms tab.'}
      submitLabel={type ? 'Save changes' : 'Add room type'}
      form={form}
      onSubmit={async (values) => {
        const fields: RoomTypeFields = { name: values.name, capacity: toNumber(values.capacity), rate: toNumber(values.rate) }
        if (type) {
          // Only what was changed is sent.
          const changes: Partial<RoomTypeFields> = {
            ...(fields.name === type.name ? {} : { name: fields.name }),
            ...(fields.capacity === type.capacity ? {} : { capacity: fields.capacity }),
            ...(fields.rate === type.rate ? {} : { rate: fields.rate }),
          }
          if (Object.keys(changes).length > 0) await changeRoomType(unitId, type.id, changes, currency)
          await onSaved()
          toast.success(`“${fields.name}” saved`)
        } else {
          // After the last one: the booking form lists the types in this order.
          const made = await addRoomType(unitId, fields, { currency, order })
          await onSaved()
          toast.success(`“${made.name}” added. Add its rooms on the Rooms tab.`)
        }
      }}
    >
      <Field label="Name" error={errors.name?.message} hint={type ? undefined : 'As the reception and the guest’s invoice will read it: “Standard Double”.'}>
        {(control) => <Input {...control} autoComplete="off" className="max-md:h-11" {...form.register('name')} />}
      </Field>
      <Field label="Sleeps" error={errors.capacity?.message} hint="The most people a booking of this type can be for.">
        {(control) => <Input {...control} inputMode="numeric" autoComplete="off" className="max-md:h-11" {...form.register('capacity')} />}
      </Field>
      <Field label={`Price a night (${currency})`} error={errors.rate?.message} hint="For the room, with VAT in it. A rate plan changes it by a percentage.">
        {(control) => <Input {...control} inputMode="decimal" autoComplete="off" className="max-md:h-11" {...form.register('rate')} />}
      </Field>
    </FormDialog>
  )
}
