import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Check, MessageSquarePlus } from 'lucide-react'
import { useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { toast } from 'sonner'
import { z } from 'zod'

import { formatDateTime } from '@/core/format'
import { EmptyState, ErrorState, LoadingRegion, SkeletonRows, StatusChip } from '@/design/patterns'
import { Button } from '@/design/ui/button'
import { Textarea } from '@/design/ui/textarea'
import { acknowledgeHandover, addHandover, type HandoverListView } from '@/data/repositories'

import { Field, FormDialog, SelectField, actionMessage, useUnit } from '../shared'

export type HandoverQuery = { data?: HandoverListView; isPending: boolean; isError: boolean; refetch: () => unknown }

/**
 * Shift handover: what the next shift needs to know, newest first, and
 * whether it was read.
 *
 * As built, on the server's notes (ADR 0028, "Handover notes"), with one
 * difference: a note belongs to a department. A reader gets the notes of
 * the departments they work in, and whoever runs the venue gets all of
 * them, each with its department named. The server makes that cut, because
 * the reception's notes name guests.
 */
export function Handover({ notes, onWrite }: { notes: HandoverQuery; onWrite?: () => void }) {
  const { unitId, may } = useUnit()
  const queryClient = useQueryClient()
  const acknowledge = useMutation({
    mutationFn: (noteId: string) => acknowledgeHandover(unitId, noteId),
    onSuccess: async (note) => {
      // The count on the tab, and the line on the front desk.
      await queryClient.invalidateQueries({ queryKey: ['unit', unitId, 'handovers'] })
      toast.success(note.acknowledgedBy ? `Marked as read by ${note.acknowledgedBy}` : 'Marked as read')
    },
    onError: async (error) => {
      await queryClient.invalidateQueries({ queryKey: ['unit', unitId, 'handovers'] })
      toast.error(actionMessage(error))
    },
  })
  const write = onWrite ? (
    <Button variant="outline" onClick={onWrite} className="max-md:h-11">
      <MessageSquarePlus aria-hidden />
      Write a handover note
    </Button>
  ) : undefined

  if (notes.isPending) {
    return (
      <LoadingRegion label="Loading handover notes" className="rounded-lg border border-border bg-surface">
        <SkeletonRows rows={3} />
      </LoadingRegion>
    )
  }
  if (notes.isError || !notes.data) return <ErrorState title="The handover notes could not be loaded" message="Nothing was lost. Try again." onRetry={() => void notes.refetch()} />
  if (notes.data.notes.length === 0) return <EmptyState title="No handover notes yet" description="A note tells the next shift what is still open." action={write} />

  // A reader of several departments is told whose note each is.
  const severalDepartments = notes.data.writesFor === 'all' || notes.data.writesFor.length > 1

  return (
    <div data-slot="handover" className="space-y-3">
      {write ? <div className="flex justify-end">{write}</div> : null}
      <ul className="divide-y divide-border rounded-lg border border-border bg-surface">
        {notes.data.notes.map((note) => (
          <li key={note.id} data-slot="handover-note" className="space-y-2 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm text-muted-foreground">
                {severalDepartments ? <span className="font-medium text-foreground">{note.department} · </span> : null}
                <span className="font-medium text-foreground">{note.shift} shift</span> · {note.by} · {formatDateTime(note.at)}
              </p>
              {note.acknowledgedBy ? (
                <StatusChip tone="good" label={`Read by ${note.acknowledgedBy}`} />
              ) : may('edit', 'tasks') ? (
                <Button variant="outline" size="sm" disabled={acknowledge.isPending} onClick={() => acknowledge.mutate(note.id)} className="max-md:h-11">
                  <Check aria-hidden />
                  Mark as read
                </Button>
              ) : (
                <StatusChip tone="warn" label="Not read yet" />
              )}
            </div>
            <p className="text-base whitespace-pre-line text-foreground">{note.text}</p>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** The department is asked for only where there is a choice to make. */
const handoverSchema = (asks: boolean) =>
  z.object({
    department: asks ? z.string().min(1, 'Choose the department the note is for.') : z.string(),
    shift: z.string().min(1, 'Choose the shift that is ending.'),
    text: z.string().trim().min(5, 'Write what the next shift needs to know.').max(800, 'Keep the note under 800 characters.'),
  })
type HandoverValues = z.infer<ReturnType<typeof handoverSchema>>

/**
 * `departments` are the ones the note can be for. With exactly one, nobody
 * is asked: it is the writer's own.
 */
export function HandoverDialog({ open, shifts, departments, onOpenChange }: { open: boolean; shifts: string[]; departments: readonly string[]; onOpenChange: (open: boolean) => void }) {
  const { unitId } = useUnit()
  const queryClient = useQueryClient()
  const asks = departments.length !== 1
  const form = useForm<HandoverValues>({ resolver: zodResolver(handoverSchema(asks)), defaultValues: { department: '', shift: '', text: '' } })
  const errors = form.formState.errors
  const shift = useWatch({ control: form.control, name: 'shift' })
  const department = useWatch({ control: form.control, name: 'department' })
  // One id for as long as the form stays open: sent twice, it makes one note.
  const [requestId, setRequestId] = useState(() => crypto.randomUUID())
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Write a handover note"
      description={asks ? 'The note is shown to the next shift of the department you choose until someone marks it as read.' : 'The note is shown to the next shift until someone marks it as read.'}
      submitLabel="Save note"
      form={form}
      onSubmit={async (values) => {
        await addHandover({ unitId, clientRequestId: requestId, shift: values.shift, text: values.text, ...(asks ? { department: values.department } : {}) })
        setRequestId(crypto.randomUUID())
        form.reset()
        await queryClient.invalidateQueries({ queryKey: ['unit', unitId, 'handovers'] })
        toast.success('Handover note saved')
      }}
    >
      {asks ? (
        <SelectField
          label="Department"
          value={department}
          onChange={(value) => form.setValue('department', value, { shouldValidate: form.formState.isSubmitted })}
          options={departments.map((entry) => ({ value: entry, label: entry }))}
          error={errors.department?.message}
        />
      ) : null}
      <SelectField label="Shift that is ending" value={shift} onChange={(value) => form.setValue('shift', value, { shouldValidate: form.formState.isSubmitted })} options={shifts.map((entry) => ({ value: entry, label: entry }))} error={errors.shift?.message} />
      <Field label="What does the next shift need to know?" error={errors.text?.message}>
        {(control) => <Textarea {...control} rows={5} {...form.register('text')} />}
      </Field>
    </FormDialog>
  )
}
