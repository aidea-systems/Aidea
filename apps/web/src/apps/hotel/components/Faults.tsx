import { zodResolver } from '@hookform/resolvers/zod'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { z } from 'zod'

import { formatDate, formatDayMonth, formatTime } from '@/core/format'
import { EmptyState, ErrorState, SkeletonRows, StatusChip } from '@/design/patterns'
import { Input } from '@/design/ui/input'
import { Textarea } from '@/design/ui/textarea'
import { FAULT_DUE_HINT, listRequestsAbout, reportFault, type TaskView } from '@/data/repositories'
import { Field, FormDialog, SelectField, TASK_PRIORITY, TASK_STATUS, useUnit } from '@/modules/shared'

/** How often a room's faults are read again, so that "done" shows without a reload. */
const REFRESH_MS = 10_000

type Place = { id: string; number: string }

const issueSchema = z.object({
  title: z.string().trim().min(3, 'Say in a few words what is wrong.').max(80, 'Keep it under 80 characters.'),
  description: z.string().trim().max(200, 'Keep the details under 200 characters.'),
  priority: z.enum(['low', 'normal', 'high', 'urgent']),
})
type IssueValues = z.infer<typeof issueSchema>

/**
 * Report an issue: a fault in the room goes to maintenance as a work order
 * linked to the room. The original has it on a housekeeper's phone; here the
 * reception reports from a room's drawer with the same form (`cleaning` says
 * which of the two is asking).
 *
 * A fault is a task for the maintenance department (apps/api, ADR 0028,
 * "Faults"), on the list of whoever repairs things at once.
 */
export function ReportIssue({ room, open, cleaning = false, onOpenChange, onReported }: { room: Place; open: boolean; cleaning?: boolean; onOpenChange: (open: boolean) => void; onReported?: (title: string) => void }) {
  const { unitId } = useUnit()
  const queryClient = useQueryClient()
  const form = useForm<IssueValues>({ resolver: zodResolver(issueSchema), defaultValues: { title: '', description: '', priority: 'normal' } })
  const priority = useWatch({ control: form.control, name: 'priority' })
  // One id for as long as the form stays open: sent twice, it makes one work order.
  const [requestId, setRequestId] = useState(() => crypto.randomUUID())
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Report an issue in room ${room.number}`}
      description={cleaning ? 'Maintenance gets a work order for this room. You can go on cleaning.' : 'Maintenance gets a work order for this room.'}
      submitLabel="Report issue"
      form={form}
      onSubmit={async (values) => {
        const order = await reportFault({ unitId, clientRequestId: requestId, title: values.title, detail: values.description, priority: values.priority, roomId: room.id })
        setRequestId(crypto.randomUUID())
        onReported?.(values.title)
        form.reset()
        await queryClient.invalidateQueries({ queryKey: ['unit', unitId] })
        toast.success(`Sent to Maintenance for room ${room.number}, due ${formatDate(order.dueAt)} at ${formatTime(order.dueAt)}`)
      }}
    >
      <Field label="What is wrong" error={form.formState.errors.title?.message}>
        {(control) => <Input {...control} autoComplete="off" className="max-md:h-11" {...form.register('title')} />}
      </Field>
      <SelectField label="How urgent" value={priority} onChange={(value) => form.setValue('priority', value as IssueValues['priority'])} options={Object.entries(TASK_PRIORITY).map(([value, entry]) => ({ value, label: entry.label }))} hint={FAULT_DUE_HINT} />
      <Field label="Details" error={form.formState.errors.description?.message} hint="Optional.">
        {(control) => <Textarea {...control} rows={2} {...form.register('description')} />}
      </Field>
    </FormDialog>
  )
}

/**
 * The faults reported for a room, newest work first: the original's
 * Maintenance tab of a room's drawer. A fault opens on Maintenance for a
 * reader who has that screen.
 */
export function RoomFaults({ room }: { room: Place }) {
  const { unitId, linkTo } = useUnit()
  // The same read as the room's requests: a fault is a task about the room, told apart by where it comes from.
  const query = useQuery({ queryKey: ['unit', unitId, 'requests', 'room', room.id], queryFn: () => listRequestsAbout(unitId, { kind: 'room', id: room.id }), refetchInterval: REFRESH_MS })
  if (query.isPending) return <SkeletonRows rows={2} />
  if (query.isError) return <ErrorState title="The faults could not be loaded" message="Nothing was lost. Try again." onRetry={() => void query.refetch()} />
  const faults = query.data.filter((task) => task.source === 'maintenance')
  if (faults.length === 0) return <EmptyState size="sm" title="No maintenance on record" description="Faults reported for this room appear here." />
  return (
    <ul data-slot="room-faults" className="divide-y divide-border">
      {faults.map((fault) => {
        const href = linkTo('maintenance', { record: fault.id })
        const body = (
          <>
            <span className="min-w-0">
              <span className="block truncate text-base font-medium text-foreground">{fault.title}</span>
              <span className="block text-sm text-muted-foreground">{progressOf(fault)}</span>
            </span>
            <StatusChip tone={fault.overdue ? 'bad' : TASK_STATUS[fault.status].tone} label={fault.overdue ? `Overdue since ${formatDayMonth(fault.dueAt)}` : TASK_STATUS[fault.status].label} />
          </>
        )
        return (
          <li key={fault.id}>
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

/** "Normal · reported 18 Dec · Stjepan": when, and who has it. */
function progressOf(fault: TaskView): string {
  const toDo = fault.status === 'open' || fault.status === 'in-progress'
  const who = fault.assigneeName ?? (toDo ? 'nobody has it yet' : undefined)
  return [`${TASK_PRIORITY[fault.priority].label} · reported ${formatDate(fault.createdAt)}`, who].filter(Boolean).join(' · ')
}
