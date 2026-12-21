import { zodResolver } from '@hookform/resolvers/zod'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ConciergeBell } from 'lucide-react'
import { useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { toast } from 'sonner'
import { z } from 'zod'

import { demoNow, formatAge, formatTime } from '@/core/format'
import { EmptyState, ErrorState, SkeletonRows, StatusChip, type Tone } from '@/design/patterns'
import { Button } from '@/design/ui/button'
import { Input } from '@/design/ui/input'
import { addRequest, dueWithinLabel, listRequestTypes, listRequestsAbout, type TaskView } from '@/data/repositories'
import { Field, FormDialog, SelectField, countOf, useUnit } from '@/modules/shared'

/** How often the list is read again, so that "done" shows here without a reload. */
const REFRESH_MS = 10_000
/** In a room's own list, how long a request that is over stays: the room keeps its history elsewhere. */
const KEPT_MS = 24 * 60 * 60 * 1000

const STATUS: Record<TaskView['status'], { label: string; tone: Tone }> = {
  open: { label: 'Open', tone: 'warn' },
  'in-progress': { label: 'In progress', tone: 'accent' },
  done: { label: 'Done', tone: 'good' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
}

type Place = { id: string; number: string }

/**
 * What was asked for a room or for a guest's stay: extra towels, a cot, an
 * iron. Said once here, it is a task for the department it belongs to, on
 * the list of everyone who works in it, and this shows how far it is.
 *
 * Not in the original, where a guest's wish is a line of text on the
 * reservation that nobody is told about. Decided with the user (ADR 0028).
 *
 * `reservationId` is the stay a new request is asked for, when there is one.
 * The list is the stay's requests, all of them; with `aboutRoom`, or with no
 * stay, it is the room's: those still to do, and those finished in the last
 * day, whoever they were for. Shown only to someone who has Tasks at this
 * property, and only while tasks are switched on for it.
 */
export function Requests({ room, reservationId, aboutRoom = false, canAsk }: { room: Place; reservationId?: string; aboutRoom?: boolean; canAsk: boolean }) {
  const { unitId, may, linkTo } = useUnit()
  const [asking, setAsking] = useState(false)
  const here = linkTo('tasks') !== null
  const about = !aboutRoom && reservationId !== undefined ? ({ kind: 'reservation', id: reservationId } as const) : ({ kind: 'room', id: room.id } as const)
  const ofRoom = about.kind === 'room'
  const query = useQuery({
    queryKey: ['unit', unitId, 'requests', about.kind, about.id],
    queryFn: () => listRequestsAbout(unitId, about),
    enabled: here,
    refetchInterval: REFRESH_MS,
  })
  if (!here) return null

  const now = demoNow()
  const toDo = (task: TaskView) => task.status === 'open' || task.status === 'in-progress'
  const over = (task: TaskView) => (task.completedAt ?? task.cancelledAt ?? task.dueAt).getTime()
  // A fault is a task about the room too; it has a list of its own (the room's Maintenance tab).
  const shown = (query.data ?? []).filter((task) => task.source !== 'maintenance' && (!ofRoom || toDo(task) || now.getTime() - over(task) < KEPT_MS))
  const open = shown.filter(toDo)

  return (
    <section data-slot="requests" className="grid gap-3 border-t border-border pt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-medium text-foreground">Requests</h3>
          {query.data ? <p className="text-sm text-muted-foreground">{shown.length === 0 ? 'Nothing asked' : open.length === 0 ? 'Everything asked is done' : `${countOf(open.length, 'request')} still to do`}</p> : null}
        </div>
        {canAsk && may('create', 'tasks') ? (
          <Button variant="outline" size="sm" onClick={() => setAsking(true)}>
            <ConciergeBell aria-hidden />
            Add request
          </Button>
        ) : null}
      </div>

      {query.isPending ? (
        <SkeletonRows rows={2} />
      ) : query.isError ? (
        <ErrorState title="The requests could not be loaded" message="Nothing was lost. Try again." onRetry={() => void query.refetch()} />
      ) : shown.length === 0 ? (
        <EmptyState size="sm" title="No requests" description="Towels, a cot, an iron: add what is asked and the department it belongs to has it on its list at once." />
      ) : (
        <ul className="divide-y divide-border">
          {shown.map((task) => (
            <li key={task.id} className="flex items-start justify-between gap-3 py-2.5">
              <div className="min-w-0 space-y-0.5">
                <p className="truncate text-base font-medium text-foreground">{task.detail ? `${task.title}: ${task.detail}` : task.title}</p>
                <p className="text-sm text-muted-foreground">{progressOf(task, now)}</p>
              </div>
              <StatusChip tone={task.overdue ? 'bad' : STATUS[task.status].tone} label={task.overdue ? 'Overdue' : STATUS[task.status].label} />
            </li>
          ))}
        </ul>
      )}

      {canAsk && may('create', 'tasks') ? <AddRequest key={`${room.id}:${reservationId ?? 'room'}`} open={asking} room={room} reservationId={reservationId} onOpenChange={setAsking} /> : null}
    </section>
  )
}

/** "Housekeeping · Jasna · done at 09:12": who has it and how far it is, in a line. */
function progressOf(task: TaskView, now: Date): string {
  const toDo = task.status === 'open' || task.status === 'in-progress'
  // "Nobody has it yet" is news only while it is still to do.
  const who = task.assigneeName ?? (toDo ? 'nobody has it yet' : undefined)
  const how =
    task.status === 'done'
      ? `done at ${formatTime(task.completedAt ?? task.dueAt)}`
      : task.status === 'cancelled'
        ? `cancelled${task.cancellationReason ? `: ${task.cancellationReason}` : ''}`
        : task.overdue
          ? `was due at ${formatTime(task.dueAt)}, ${formatAge(task.dueAt, now)}`
          : `due at ${formatTime(task.dueAt)}`
  return [task.department, who, how].filter(Boolean).join(' · ')
}

const requestSchema = z.object({
  requestTypeId: z.string().min(1, 'Choose what is asked.'),
  detail: z.string().trim().max(200, 'Keep it under 200 characters.'),
})
type RequestValues = z.infer<typeof requestSchema>

/** Add a request: one of the kinds the property offers, with a word more if it needs one. */
function AddRequest({ open, room, reservationId, onOpenChange }: { open: boolean; room: Place; reservationId?: string; onOpenChange: (open: boolean) => void }) {
  const { unitId } = useUnit()
  const queryClient = useQueryClient()
  // Read each time the form opens: the property keeps its own list (Tasks, "Request types"), and a kind added
  // or switched off a moment ago, on another screen, must be what this form offers.
  const types = useQuery({ queryKey: ['unit', unitId, 'request-types'], queryFn: () => listRequestTypes(unitId), enabled: open, staleTime: 0 })
  const form = useForm<RequestValues>({ resolver: zodResolver(requestSchema), defaultValues: { requestTypeId: '', detail: '' } })
  const errors = form.formState.errors
  const chosenId = useWatch({ control: form.control, name: 'requestTypeId' })
  const chosen = (types.data ?? []).find((type) => type.id === chosenId)
  // One id for as long as the form stays open: sent twice, it makes one request.
  const [requestId, setRequestId] = useState(() => crypto.randomUUID())

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Add a request for room ${room.number}`}
      description={reservationId === undefined ? 'The department it belongs to has it on its list at once.' : 'The department it belongs to has it on its list at once, and it stays with this stay.'}
      submitLabel="Add request"
      form={form}
      onSubmit={async (values) => {
        const task = await addRequest({
          unitId,
          clientRequestId: requestId,
          requestTypeId: values.requestTypeId,
          detail: values.detail,
          roomId: room.id,
          ...(reservationId === undefined ? {} : { reservationId }),
        })
        setRequestId(crypto.randomUUID())
        form.reset()
        await queryClient.invalidateQueries({ queryKey: ['unit', unitId] })
        toast.success(`${task.title}: asked of ${task.department}, due at ${formatTime(task.dueAt)}`)
      }}
    >
      {types.data ? (
        // Only once the list is here: a list opened while it loads would stay empty.
        <SelectField
          label="What is asked?"
          value={chosenId}
          onChange={(value) => form.setValue('requestTypeId', value, { shouldValidate: form.formState.isSubmitted })}
          options={types.data.map((type) => ({ value: type.id, label: `${type.title} · ${type.department}` }))}
          placeholder="Choose a request"
          error={errors.requestTypeId?.message}
          hint={chosen ? `Goes to ${chosen.department}, due within ${dueWithinLabel(chosen.dueInMinutes)}.` : undefined}
        />
      ) : types.isError ? (
        <ErrorState title="The kinds of request could not be loaded" message="Nothing was lost. Try again." onRetry={() => void types.refetch()} />
      ) : (
        <SkeletonRows rows={1} />
      )}
      <Field label="Anything more" error={errors.detail?.message} hint="How many, which size, by when. Not the guest's name: everyone in the department reads this, and the room is enough.">
        {(control) => <Input {...control} autoComplete="off" className="max-md:h-11" {...form.register('detail')} />}
      </Field>
    </FormDialog>
  )
}
