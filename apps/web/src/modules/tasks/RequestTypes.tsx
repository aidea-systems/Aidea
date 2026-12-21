import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Pencil, Plus } from 'lucide-react'
import { useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { toast } from 'sonner'
import { z } from 'zod'

import { EmptyState, ErrorState, LoadingRegion, SkeletonRows, StatusChip } from '@/design/patterns'
import { Button } from '@/design/ui/button'
import { Input } from '@/design/ui/input'
import { addRequestType, changeRequestType, dueWithinLabel, listRequestTypes, setRequestTypeActive, type RequestTypeFields, type RequestTypeView } from '@/data/repositories'

import { Field, FormDialog, SelectField, TASK_PRIORITY, actionMessage, useUnit } from '../shared'

/**
 * The property's own list of the kinds of request it gets often: what
 * "Add request" offers. Not in the original, which has no requests
 * (decided with the user; ADR 0028, decision 7, and docs/modules/tasks.md,
 * "TaskTemplate").
 *
 * Whoever runs the property adds a kind, changes one and switches one off
 * or back on. Nothing is deleted: a kind that is switched off is offered
 * to nobody and stays in the list under its own heading. A change moves
 * no request already made, because a task copied its words when it was
 * added; the form says so.
 *
 * `departments` are the ones a task can go to, as "Add task" offers them.
 */
export function RequestTypes({ departments }: { departments: readonly string[] }) {
  const { unitId } = useUnit()
  const queryClient = useQueryClient()
  // Under the name the request form reads by, so that a change here drops what that form had read.
  const types = useQuery({ queryKey: ['unit', unitId, 'request-types', 'all'], queryFn: () => listRequestTypes(unitId, { all: true }) })
  const [form, setForm] = useState<{ type?: RequestTypeView } | null>(null)
  const reread = () => queryClient.invalidateQueries({ queryKey: ['unit', unitId, 'request-types'] })

  const switched = useMutation({
    mutationFn: (type: RequestTypeView) => setRequestTypeActive(unitId, type.id, !type.active),
    onSuccess: async (type) => {
      await reread()
      toast.success(type.active ? `“${type.title}” is offered again` : `“${type.title}” is switched off. Requests already made stay.`)
    },
    onError: async (error) => {
      await reread()
      toast.error(actionMessage(error))
    },
  })

  const add = (
    <Button onClick={() => setForm({})} className="max-md:h-11">
      <Plus aria-hidden />
      Add request type
    </Button>
  )

  if (types.isPending) {
    return (
      <LoadingRegion label="Loading request types" className="rounded-lg border border-border bg-surface">
        <SkeletonRows rows={4} />
      </LoadingRegion>
    )
  }
  if (types.isError || !types.data) return <ErrorState title="The request types could not be loaded" message="Nothing was lost. Try again." onRetry={() => void types.refetch()} />

  const offered = types.data.filter((type) => type.active)
  const off = types.data.filter((type) => !type.active)
  const dialog = form ? <RequestTypeDialog key={form.type?.id ?? 'new'} type={form.type} departments={departments} onClose={() => setForm(null)} onSaved={reread} /> : null

  if (types.data.length === 0) {
    return (
      <>
        <EmptyState title="No request types yet" description="A request type is something guests ask for often, such as extra towels. The reception picks it under “Add request” and it goes to its department." action={add} />
        {dialog}
      </>
    )
  }

  const row = (type: RequestTypeView) => (
    <li key={type.id} data-slot="request-type" data-active={type.active} className="flex flex-wrap items-center justify-between gap-3 p-4">
      <div className="min-w-0">
        <p className={type.active ? 'font-medium text-foreground' : 'font-medium text-muted-foreground'}>{type.title}</p>
        <p className="text-sm text-muted-foreground">
          {type.department} · {TASK_PRIORITY[type.priority].label} · due within {dueWithinLabel(type.dueInMinutes)}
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
    <div data-slot="request-types" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">What the reception picks from under “Add request”. Each goes to its department and is due within its time.</p>
        {add}
      </div>
      {offered.length > 0 ? (
        <ul aria-label="Request types on offer" className="divide-y divide-border rounded-lg border border-border bg-surface">
          {offered.map(row)}
        </ul>
      ) : (
        <p className="rounded-lg border border-border bg-surface p-4 text-sm text-muted-foreground">Every request type is switched off, so “Add request” offers nothing.</p>
      )}
      {off.length > 0 ? (
        <section className="space-y-2">
          <h3 className="text-sm font-semibold text-foreground">Switched off</h3>
          <ul aria-label="Request types switched off" className="divide-y divide-border rounded-lg border border-border bg-surface">
            {off.map(row)}
          </ul>
        </section>
      ) : null}
      {dialog}
    </div>
  )
}

/** How long a kind of request may take, as the form offers it. A kind with another time keeps it: it is offered beside these. */
const DUE_WITHIN = [10, 15, 20, 30, 45, 60, 120, 240, 480, 1440]

const typeSchema = z.object({
  title: z.string().trim().min(2, 'Say in a few words what guests ask for.').max(80, 'Keep it under 80 characters.'),
  department: z.string().min(1, 'Choose the department it goes to.'),
  priority: z.enum(['low', 'normal', 'high', 'urgent']),
  due: z.string().min(1, 'Choose how long it may take.'),
})
type TypeValues = z.infer<typeof typeSchema>

/** Adds a kind of request, or changes the one given. Mounted while it is open. */
function RequestTypeDialog({ type, departments, onClose, onSaved }: { type?: RequestTypeView; departments: readonly string[]; onClose: () => void; onSaved: () => Promise<unknown> }) {
  const { unitId } = useUnit()
  const form = useForm<TypeValues>({
    resolver: zodResolver(typeSchema),
    defaultValues: type ? { title: type.title, department: type.department, priority: type.priority, due: String(type.dueInMinutes) } : { title: '', department: '', priority: 'normal', due: '' },
  })
  const errors = form.formState.errors
  const [department, priority, due] = useWatch({ control: form.control, name: ['department', 'priority', 'due'] })
  // What the kind has now is always on offer, also where the lists here do not hold it.
  const departmentOptions = [...new Set([...departments, ...(type ? [type.department] : [])])]
  const dueOptions = [...new Set([...DUE_WITHIN, ...(type ? [type.dueInMinutes] : [])])].sort((a, b) => a - b)

  return (
    <FormDialog
      open
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
      title={type ? 'Change request type' : 'Add request type'}
      description={type ? 'Requests already made keep their words. The next ones follow what is set here.' : 'It is offered under “Add request” at once, at the end of the list.'}
      submitLabel={type ? 'Save changes' : 'Add request type'}
      form={form}
      onSubmit={async (values) => {
        const fields: RequestTypeFields = { title: values.title, department: values.department, priority: values.priority, dueInMinutes: Number(values.due) }
        if (type) {
          // Only what was changed is sent.
          const changes: Partial<RequestTypeFields> = {
            ...(fields.title === type.title ? {} : { title: fields.title }),
            ...(fields.department === type.department ? {} : { department: fields.department }),
            ...(fields.priority === type.priority ? {} : { priority: fields.priority }),
            ...(fields.dueInMinutes === type.dueInMinutes ? {} : { dueInMinutes: fields.dueInMinutes }),
          }
          if (Object.keys(changes).length > 0) await changeRequestType(unitId, type.id, changes)
          await onSaved()
          toast.success(`“${fields.title}” saved`)
        } else {
          const made = await addRequestType(unitId, fields)
          await onSaved()
          toast.success(`“${made.title}” added. The reception can pick it now.`)
        }
      }}
    >
      <Field label="What do guests ask for?" error={errors.title?.message} hint={type ? undefined : 'A few words, as the reception will read them: “Hair dryer”.'}>
        {(control) => <Input {...control} autoComplete="off" className="max-md:h-11" {...form.register('title')} />}
      </Field>
      <SelectField
        label="Department"
        value={department}
        onChange={(value) => form.setValue('department', value, { shouldValidate: form.formState.isSubmitted })}
        options={departmentOptions.map((entry) => ({ value: entry, label: entry }))}
        error={errors.department?.message}
      />
      <SelectField label="Priority" value={priority} onChange={(value) => form.setValue('priority', value as TypeValues['priority'])} options={Object.entries(TASK_PRIORITY).map(([value, entry]) => ({ value, label: entry.label }))} />
      <SelectField
        label="Due within"
        value={due}
        onChange={(value) => form.setValue('due', value, { shouldValidate: form.formState.isSubmitted })}
        options={dueOptions.map((minutes) => ({ value: String(minutes), label: dueWithinLabel(minutes) }))}
        error={errors.due?.message}
      />
    </FormDialog>
  )
}
