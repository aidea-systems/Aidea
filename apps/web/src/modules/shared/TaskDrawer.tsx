import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'

import { formatDateTime } from '@/core/format'
import { RecordDrawer, StatusChip, SummaryFacts } from '@/design/patterns'
import { Button } from '@/design/ui/button'
import { Label } from '@/design/ui/label'
import { Textarea } from '@/design/ui/textarea'
import { assignTask, cancelTask, listDeskStaff, setTaskStatus, type TaskView } from '@/data/repositories'

import { SelectField } from './FormDialog'
import { wordsOf } from './format'
import { actionMessage } from './query'
import { TASK_PRIORITY, TASK_STATUS, TASK_WORDS, isTaskToDo, taskWhere, type TaskPlace, type TaskWords } from './tasks'
import { useUnit } from './useUnit'

/**
 * One task in a drawer, with the steps that can be taken on it. Tasks and
 * Maintenance both open it: a fault is a task for the maintenance
 * department (apps/api, ADR 0028, "Faults"), and what can be done with it
 * is the same.
 *
 * Not in the original, where each screen has a drawer of its own and a task
 * can only be moved on: here it can also be given to someone and cancelled
 * with a reason (decided with the user).
 */

const NOBODY = 'nobody'
const COMES_FROM: Readonly<Record<string, string>> = { manual: 'Added by hand', 'guest-request': 'A guest asked', maintenance: 'Reported as a fault' }

export function TaskDrawer({
  task,
  open,
  loading,
  place,
  module,
  words = TASK_WORDS,
  onClose,
}: {
  task: TaskView | undefined
  open: boolean
  loading: boolean
  place: TaskPlace | undefined
  /** The screen module the drawer is opened from: its permissions decide what the reader may do here. */
  module: string
  words?: TaskWords
  onClose: () => void
}) {
  const { unitId, may, linkTo } = useUnit()
  const queryClient = useQueryClient()
  // Someone who may add here hands work out; everyone else does it, and their steps go through their own list.
  const manages = may('create', module)
  const [cancelling, setCancelling] = useState(false)
  const [reason, setReason] = useState('')
  const staff = useQuery({ queryKey: ['unit', unitId, 'task-staff'], queryFn: () => listDeskStaff(unitId), enabled: open && manages })
  // The list, and whatever else shows the same task: a stay's requests, a room's faults.
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['unit', unitId] })
  const outcome = (said: (done: TaskView) => string) => ({
    onSuccess: async (done: TaskView) => {
      await refresh()
      toast.success(said(done))
    },
    onError: async (error: unknown) => {
      // A refusal usually means the list is out of date: a colleague took it a moment ago.
      await refresh()
      toast.error(actionMessage(error))
    },
  })
  const move = useMutation({
    mutationFn: (status: 'open' | 'in-progress' | 'done') => setTaskStatus(unitId, task?.id ?? '', status, { own: !manages }),
    ...outcome((moved) => `${moved.title}: ${TASK_STATUS[moved.status].label.toLowerCase()}`),
  })
  const assign = useMutation({
    mutationFn: (staffMemberId: string | null) => assignTask(unitId, task?.id ?? '', staffMemberId),
    ...outcome((done) => (done.assigneeName ? `${done.title}: given to ${done.assigneeName}` : `${done.title}: given to nobody`)),
  })
  const cancel = useMutation({
    mutationFn: () => cancelTask(unitId, task?.id ?? '', reason.trim()),
    ...outcome((done) => {
      setCancelling(false)
      return `${done.title}: cancelled`
    }),
  })
  const busy = move.isPending || assign.isPending || cancel.isPending
  const steps: { status: 'open' | 'in-progress' | 'done'; label: string }[] = !task
    ? []
    : task.status === 'done'
      ? manages
        ? [{ status: 'open', label: 'Open again' }]
        : []
      : task.status === 'cancelled'
        ? []
        : [...(task.status === 'open' ? [{ status: 'in-progress' as const, label: words.start }] : []), { status: 'done' as const, label: 'Mark as done' }]
  const stayHref = task?.stay ? linkTo('reservations', { record: task.stay.id }) : null
  // A fault's room opens with the fault as the reason, should the room have to go out of order for it.
  const placeHref = task?.room && place?.path ? linkTo(place.path, { record: task.room.id, ...(task.source === 'maintenance' && isTaskToDo(task) ? { fault: task.title } : {}) }) : null
  const noun = words.noun.toLowerCase()

  return (
    <RecordDrawer
      open={open}
      onOpenChange={(next) => (next ? undefined : onClose())}
      title={task?.title ?? words.noun}
      subtitle={task ? taskWhere(task, place) : undefined}
      chip={task ? <StatusChip tone={TASK_STATUS[task.status].tone} label={TASK_STATUS[task.status].label} /> : undefined}
      status={loading ? 'loading' : task ? 'ready' : 'empty'}
      empty={{ title: `${words.noun} not on the list`, description: 'It may have been taken by a colleague, or finished more than a week ago.' }}
      summary={
        task ? (
          <div className="space-y-4">
            {task.overdue ? <StatusChip tone="bad" label={`Overdue since ${formatDateTime(task.dueAt)}`} /> : null}
            {task.detail ? <p className="text-base text-foreground">{task.detail}</p> : null}
            <SummaryFacts
              facts={[
                ...(place && task.room ? [{ label: place.label, value: task.room.number }] : []),
                { label: 'Assigned to', value: task.mine ? 'You' : (task.assigneeName ?? 'Nobody yet') },
                { label: 'Priority', value: TASK_PRIORITY[task.priority].label },
                { label: 'Due', value: formatDateTime(task.dueAt) },
                { label: task.source === 'maintenance' ? 'Reported' : 'Added', value: formatDateTime(task.createdAt) },
                { label: 'Comes from', value: COMES_FROM[task.source] ?? wordsOf(task.source) },
                ...(task.completedAt ? [{ label: 'Done', value: formatDateTime(task.completedAt) }] : []),
                ...(task.cancelledAt ? [{ label: 'Cancelled', value: formatDateTime(task.cancelledAt) }] : []),
                ...(task.cancellationReason ? [{ label: 'Reason', value: task.cancellationReason }] : []),
              ]}
            />
            {placeHref || (task.stay && stayHref) ? (
              <p className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
                {task.room && place && placeHref ? (
                  <Link to={placeHref} className="font-medium text-foreground underline underline-offset-4">
                    Open {place.label.toLowerCase()} {task.room.number}
                  </Link>
                ) : null}
                {task.stay && stayHref ? (
                  <Link to={stayHref} className="font-medium text-foreground underline underline-offset-4">
                    Asked for reservation {task.stay.code}
                  </Link>
                ) : null}
              </p>
            ) : null}
            {manages && isTaskToDo(task) && staff.data ? (
              <SelectField
                label="Assign to"
                value={task.assigneeId ?? NOBODY}
                onChange={(value) => assign.mutate(value === NOBODY ? null : value)}
                options={[{ value: NOBODY, label: 'Nobody: offered to the department' }, ...staff.data.map((entry) => ({ value: entry.staffMemberId, label: entry.name }))]}
                placeholder="Choose someone"
                hint={`A ${noun} nobody has is offered to everyone of its department; whoever starts it has it.`}
              />
            ) : null}
            {cancelling && isTaskToDo(task) ? (
              <div className="grid gap-1.5">
                <Label htmlFor="task-cancel-reason">Why is it cancelled?</Label>
                <Textarea id="task-cancel-reason" rows={2} maxLength={200} value={reason} onChange={(event) => setReason(event.target.value)} />
                <p className="text-sm text-muted-foreground">A cancelled {noun} does not come back. For one that was only finished too soon, use "Open again".</p>
                <div className="flex flex-wrap gap-2">
                  <Button variant="destructive" disabled={busy || reason.trim().length === 0} onClick={() => cancel.mutate()} className="max-md:h-11">
                    Cancel the {noun}
                  </Button>
                  <Button variant="ghost" disabled={busy} onClick={() => setCancelling(false)} className="max-md:h-11">
                    Keep it
                  </Button>
                </div>
              </div>
            ) : null}
          </div>
        ) : undefined
      }
      actions={
        task && may('edit', module) && (steps.length > 0 || (manages && isTaskToDo(task))) ? (
          <div className="flex flex-wrap gap-2">
            {manages && isTaskToDo(task) && !cancelling ? (
              <Button variant="ghost" disabled={busy} onClick={() => setCancelling(true)} className="max-md:h-11">
                Cancel {noun}
              </Button>
            ) : null}
            {steps.map((step, index) => (
              <Button key={step.status} variant={index === steps.length - 1 && step.status === 'done' ? 'default' : 'outline'} disabled={busy} onClick={() => move.mutate(step.status)} className="max-md:h-11 max-md:flex-1">
                {step.label}
              </Button>
            ))}
          </div>
        ) : undefined
      }
    />
  )
}
