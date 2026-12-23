import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useForm, useWatch } from 'react-hook-form'
import { toast } from 'sonner'
import { z } from 'zod'

import { Button } from '@/design/ui/button'
import { Input } from '@/design/ui/input'
import { addRoom, changeRoom, setRoomActive, type RoomFields, type RoomSetupView, type RoomTypeSetupView } from '@/data/repositories'
import { Field, FormDialog, SelectField, actionMessage, countOf, useUnit } from '@/modules/shared'

/**
 * The rooms of the hotel as whoever runs it sets them up: a room added,
 * its number or floor changed, a room taken out of use and brought back.
 * Not in the original, whose rooms are generated (decided with the user).
 *
 * "Out of use" is not "out of order": a room out of order is waiting for a
 * repair and stays on the board; a room out of use is no longer let at all
 * (the wing is closed, two rooms were made into one) and leaves the board
 * and the occupancy. Nothing is deleted: it stays in a list under the
 * floors and can be brought back.
 */

const NUMBER = z.string().trim().min(1, 'Give the room its number.').max(10, 'Keep it under 10 characters.')
const FLOOR = z
  .string()
  .trim()
  .regex(/^-?\d{1,3}$/, 'Enter the floor as a whole number; 0 is the ground floor.')
  .refine((value) => Number(value) >= -5 && Number(value) <= 200, 'A floor is between -5 and 200.')

const addSchema = z.object({ number: NUMBER, floor: FLOOR, roomTypeId: z.string().min(1, 'Choose the room type.') })
type AddValues = z.infer<typeof addSchema>

/** "Add room": a number, a floor and a type. The type is said once. */
export function AddRoomDialog({ types, open, onOpenChange }: { types: RoomTypeSetupView[]; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { unitId } = useUnit()
  const queryClient = useQueryClient()
  const offered = types.filter((type) => type.active)
  const form = useForm<AddValues>({ resolver: zodResolver(addSchema), defaultValues: { number: '', floor: '', roomTypeId: offered.length === 1 ? (offered[0]?.id ?? '') : '' } })
  const errors = form.formState.errors
  const roomTypeId = useWatch({ control: form.control, name: 'roomTypeId' })

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Add room"
      description="The room is clean and can be booked at once. Its type cannot be changed afterwards."
      submitLabel="Add room"
      form={form}
      onSubmit={async (values) => {
        const made = await addRoom(unitId, { number: values.number, floor: Number(values.floor), roomTypeId: values.roomTypeId })
        // The board, the chart and the room types' counts all follow.
        await queryClient.invalidateQueries({ queryKey: ['unit', unitId] })
        toast.success(`Room ${made.number} added`)
      }}
    >
      {offered.length === 0 ? (
        <p role="alert" className="text-sm text-bad">
          The hotel has no room type on offer. Add one on the Room types tab first.
        </p>
      ) : null}
      <Field label="Number" error={errors.number?.message} hint="As it is on the door: “204”.">
        {(control) => <Input {...control} autoComplete="off" className="max-md:h-11" {...form.register('number')} />}
      </Field>
      <Field label="Floor" error={errors.floor?.message} hint="0 is the ground floor.">
        {(control) => <Input {...control} inputMode="numeric" autoComplete="off" className="max-md:h-11" {...form.register('floor')} />}
      </Field>
      <SelectField
        label="Room type"
        value={roomTypeId}
        onChange={(value) => form.setValue('roomTypeId', value, { shouldValidate: form.formState.isSubmitted })}
        options={offered.map((type) => ({ value: type.id, label: `${type.name} · sleeps ${type.capacity}` }))}
        error={errors.roomTypeId?.message}
      />
    </FormDialog>
  )
}

const editSchema = z.object({ number: NUMBER, floor: FLOOR })
type EditValues = z.infer<typeof editSchema>

/** "Change number or floor" of a room. Its reservations stay with it. */
export function EditRoomDialog({ room, open, onOpenChange }: { room: { id: string; number: string; floor: number; typeName: string }; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { unitId } = useUnit()
  const queryClient = useQueryClient()
  const form = useForm<EditValues>({ resolver: zodResolver(editSchema), defaultValues: { number: room.number, floor: String(room.floor) } })
  const errors = form.formState.errors

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Change room ${room.number}`}
      description={`Its reservations stay with the room. It stays a ${room.typeName}: the type of a room cannot be changed.`}
      submitLabel="Save changes"
      form={form}
      onSubmit={async (values) => {
        const floor = Number(values.floor)
        // Only what was changed is sent.
        const changes: Partial<RoomFields> = { ...(values.number === room.number ? {} : { number: values.number }), ...(floor === room.floor ? {} : { floor }) }
        const saved = Object.keys(changes).length > 0 ? await changeRoom(unitId, room.id, changes) : room
        await queryClient.invalidateQueries({ queryKey: ['unit', unitId] })
        toast.success(`Room ${saved.number} saved`)
      }}
    >
      <Field label="Number" error={errors.number?.message}>
        {(control) => <Input {...control} autoComplete="off" className="max-md:h-11" {...form.register('number')} />}
      </Field>
      <Field label="Floor" error={errors.floor?.message} hint="0 is the ground floor.">
        {(control) => <Input {...control} inputMode="numeric" autoComplete="off" className="max-md:h-11" {...form.register('floor')} />}
      </Field>
    </FormDialog>
  )
}

/** The rooms taken out of use, under the floors, each with "Bring back". Nothing when there is none. */
export function RoomsNotInUse({ rooms }: { rooms: RoomSetupView[] }) {
  const { unitId } = useUnit()
  const queryClient = useQueryClient()
  const back = useMutation({
    mutationFn: (room: RoomSetupView) => setRoomActive(unitId, room.id, true),
    onSuccess: async (done) => {
      await queryClient.invalidateQueries({ queryKey: ['unit', unitId] })
      toast.success(`Room ${done.number} is in use again`)
    },
    onError: (error) => toast.error(actionMessage(error)),
  })
  if (rooms.length === 0) return null

  return (
    <section data-slot="rooms-not-in-use" className="space-y-2">
      <h3 className="text-sm font-semibold text-foreground">{`Not in use · ${countOf(rooms.length, 'room')}`}</h3>
      <p className="text-sm text-muted-foreground">Rooms the hotel no longer lets. They take no reservation and are not counted in occupancy.</p>
      <ul aria-label="Rooms not in use" className="divide-y divide-border rounded-lg border border-border bg-surface">
        {rooms.map((room) => (
          <li key={room.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
            <div className="min-w-0">
              <p className="font-medium text-muted-foreground">{`Room ${room.number}`}</p>
              <p className="text-sm text-muted-foreground">{`${room.typeName} · floor ${room.floor}`}</p>
            </div>
            <Button variant="outline" size="sm" disabled={back.isPending} onClick={() => back.mutate(room)} className="max-md:h-11">
              Bring back
            </Button>
          </li>
        ))}
      </ul>
    </section>
  )
}
