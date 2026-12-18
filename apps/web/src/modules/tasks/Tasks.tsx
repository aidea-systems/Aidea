import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { z } from 'zod'

import type { TasksConfig } from '@/core/packs'
import { demoNow, formatAge, formatDateTime } from '@/core/format'
import { DataTable, EmptyState, KpiCard, PageHeader, RecordDrawer, StatusChip, SummaryFacts, type DataTableColumn, type Tone } from '@/design/patterns'
import { Button } from '@/design/ui/button'
import { Input } from '@/design/ui/input'
import { Label } from '@/design/ui/label'
import { Textarea } from '@/design/ui/textarea'
import { addTask, assignTask, cancelTask, listDeskStaff, listTasks, setTaskStatus, type TaskListView, type TaskView } from '@/data/repositories'

import { Field, FormDialog, SelectField, actionMessage, countOf, define, loadError, statusOf, useRecordParam, useUnit, wordsOf } from '../shared'

const SOURCE = 'Tasks entered here'
/** How often the list is read again, so that a task someone added is on the screen without a reload. */
const REFRESH_MS = 10_000
const STATUS: Record<TaskView['status'], { label: string; tone: Tone }> = {
  open: { label: 'Open', tone: 'warn' },
  'in-progress': { label: 'In progress', tone: 'accent' },
  done: { label: 'Done', tone: 'good' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
}
const PRIORITY: Record<TaskView['priority'], { label: string; rank: number }> = { high: { label: 'High', rank: 0 }, normal: { label: 'Normal', rank: 1 }, low: { label: 'Low', rank: 2 } }
const isToDo = (task: TaskView) => task.status === 'open' || task.status === 'in-progress'
const NOBODY = 'nobody'

type TasksQuery = { data?: TaskListView; isPending: boolean; isError: boolean; refetch: () => unknown }

/**
 * Tasks (spec 8.3), on the tasks of the server (ADR 0028).
 *
 * The original has four tabs: tasks, checklists, incidents and the shift
 * handover. Only tasks have a backend, so only they are here, and the cards
 * for checklists and incidents are left out with their tabs.
 *
 * Who reads what follows the role. Someone who may add a task hands work
 * out and sees every task of the unit. Everyone else does the work and sees
 * their own: what is given to the staff member they are linked to, and what
 * their department has that nobody took yet. Starting or finishing one of
 * those makes it theirs.
 *
 * Not in the original: the place a task is for (`placeLabel`, the pack's
 * word for it), giving a task to someone, and cancelling one with a reason.
 * `departments` are the departments of the application a task can go to;
 * the original offered those some task already had.
 */
export function Tasks({ departments, placeLabel }: { config: TasksConfig; departments: readonly string[]; placeLabel?: string }) {
  const { unitId, unitName, labelOf, may } = useUnit()
  const [recordId, setRecord] = useRecordParam()
  const [adding, setAdding] = useState(false)
  const canAdd = may('create', 'tasks')

  const tasks = useQuery({ queryKey: ['unit', unitId, 'tasks', canAdd], queryFn: () => listTasks(unitId, { all: canAdd }), refetchInterval: REFRESH_MS })

  const rows = tasks.data?.tasks ?? []
  const now = demoNow()
  const open = rows.filter(isToDo)
  const mine = open.filter((task) => task.mine)
  const overdue = open.filter((task) => task.overdue)
  const offered = [...new Set([...departments, ...rows.map((task) => task.department)])].sort()

  return (
    <div data-slot="tasks" className="space-y-6">
      <PageHeader
        title={labelOf('tasks', 'Tasks')}
        context={unitName}
        primaryAction={
          canAdd ? (
            <Button onClick={() => setAdding(true)} className="max-md:h-11">
              <Plus aria-hidden />
              Add task
            </Button>
          ) : undefined
        }
      />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard
          label="Open tasks"
          value={tasks.data ? String(open.length) : undefined}
          status={statusOf(tasks)}
          error={loadError('The tasks', tasks)}
          definition={define(
            canAdd ? 'Tasks that are open or in progress, whoever they are assigned to.' : 'Tasks that are open or in progress: yours, and those of your department that nobody has taken.',
            SOURCE,
            now,
            canAdd ? 'All departments of this unit.' : 'Your own list.',
          )}
          footer={tasks.data ? <p className="text-sm text-muted-foreground">{mine.length === 0 ? 'None assigned to you' : `${mine.length} assigned to you`}</p> : undefined}
        />
        <KpiCard label="Overdue" value={tasks.data ? String(overdue.length) : undefined} status={statusOf(tasks)} error={loadError('The tasks', tasks)} definition={define('Open tasks whose due time has passed.', SOURCE, now, 'Open and in-progress tasks.')} />
      </div>

      {tasks.data && !tasks.data.linked ? (
        <EmptyState
          title="You are not listed as staff here"
          description="Your sign-in is not linked to a staff member of this unit, so no task can be given to you or taken by you. Ask an owner to link it under Users and roles."
        />
      ) : (
        <TaskList tasks={tasks} departments={offered} placeLabel={placeLabel} canAdd={canAdd} onOpen={setRecord} selected={recordId} />
      )}

      <TaskDrawer key={recordId ?? 'none'} task={rows.find((task) => task.id === recordId)} open={recordId !== null} loading={tasks.isPending} placeLabel={placeLabel} onClose={() => setRecord(null)} />
      {canAdd ? <AddTask open={adding} departments={departments} onOpenChange={setAdding} /> : null}
    </div>
  )
}

/** "Housekeeping · Room 204 · guest request": where a task goes, what it is for, and where it comes from. */
const whereOf = (task: TaskView, placeLabel: string | undefined) =>
  [task.department, placeLabel && task.room ? `${placeLabel} ${task.room.number}` : undefined, task.source === 'manual' ? undefined : wordsOf(task.source).toLowerCase()].filter(Boolean).join(' · ')

function TaskList({ tasks, departments, placeLabel, canAdd, onOpen, selected }: { tasks: TasksQuery; departments: string[]; placeLabel: string | undefined; canAdd: boolean; onOpen: (id: string) => void; selected: string | null }) {
  const now = demoNow()
  // The reader's own open tasks come first; the server already puts what is to do before the rest, the soonest due on top.
  const rows = [...(tasks.data?.tasks ?? [])].sort((a, b) => Number(!isToDo(a)) - Number(!isToDo(b)) || Number(b.mine) - Number(a.mine))
  const columns: DataTableColumn<TaskView>[] = [
    {
      id: 'task',
      header: 'Task',
      sortValue: (task) => task.title,
      cell: (task) => (
        <span className="block min-w-0">
          <span className="block truncate font-medium text-foreground">{task.detail ? `${task.title}: ${task.detail}` : task.title}</span>
          <span className="block truncate text-sm text-muted-foreground">{whereOf(task, placeLabel)}</span>
        </span>
      ),
    },
    { id: 'assignee', header: 'Assigned to', hideOnPhone: true, sortValue: (task) => task.assigneeName, cell: (task) => (task.mine ? <StatusChip tone="accent" label="You" /> : (task.assigneeName ?? <span className="text-muted-foreground">Nobody yet</span>)) },
    { id: 'priority', header: 'Priority', hideOnPhone: true, sortValue: (task) => PRIORITY[task.priority].rank, cell: (task) => PRIORITY[task.priority].label },
    { id: 'due', header: 'Due', sortValue: (task) => task.dueAt, cell: (task) => (task.overdue ? <StatusChip tone="bad" label={`Overdue, ${formatAge(task.dueAt, now)}`} /> : <span className={isToDo(task) ? undefined : 'text-muted-foreground'}>{formatDateTime(task.dueAt)}</span>) },
    { id: 'status', header: 'Status', sortValue: (task) => task.status, cell: (task) => <StatusChip tone={STATUS[task.status].tone} label={STATUS[task.status].label} /> },
  ]
  return (
    <DataTable
      label="Tasks"
      rows={rows}
      columns={columns}
      getRowId={(task) => task.id}
      searchText={(task) => `${task.title} ${task.detail ?? ''} ${task.department} ${task.assigneeName ?? ''} ${task.room?.number ?? ''}`}
      searchPlaceholder="Search tasks"
      filters={[
        {
          id: 'whose',
          label: 'Assigned to',
          options: [
            { value: 'mine', label: 'Me' },
            { value: 'nobody', label: 'Nobody yet' },
          ],
          matches: (task, value) => (value === 'mine' ? task.mine : task.assigneeName === undefined),
        },
        { id: 'status', label: 'Status', options: [{ value: 'overdue', label: 'Overdue' }, ...Object.entries(STATUS).map(([value, entry]) => ({ value, label: entry.label }))], matches: (task, value) => (value === 'overdue' ? task.overdue : task.status === value) },
        { id: 'department', label: 'Department', options: departments.map((department) => ({ value: department, label: department })), matches: (task, value) => task.department === value },
      ]}
      pageSize={12}
      onRowClick={(task) => onOpen(task.id)}
      selectedRowId={selected ?? undefined}
      status={statusOf(tasks)}
      error={loadError('The tasks', tasks)}
      empty={
        canAdd
          ? { title: 'No tasks', description: 'Tasks appear here when someone adds one, or asks for something for a guest.' }
          : { title: 'Nothing to do right now', description: 'A task appears here when it is given to you, or when your department is asked for something.' }
      }
    />
  )
}

function TaskDrawer({ task, open, loading, placeLabel, onClose }: { task: TaskView | undefined; open: boolean; loading: boolean; placeLabel: string | undefined; onClose: () => void }) {
  const { unitId, may, linkTo } = useUnit()
  const queryClient = useQueryClient()
  // Someone who may add a task hands work out; everyone else does it, and their steps go through their own list.
  const manages = may('create', 'tasks')
  const [cancelling, setCancelling] = useState(false)
  const [reason, setReason] = useState('')
  const staff = useQuery({ queryKey: ['unit', unitId, 'task-staff'], queryFn: () => listDeskStaff(unitId), enabled: open && manages })
  // The list, and whatever else shows the same task: a stay's requests.
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['unit', unitId] })
  const outcome = (said: (done: TaskView) => string) => ({
    onSuccess: async (done: TaskView) => {
      await refresh()
      toast.success(said(done))
    },
    onError: async (error: unknown) => {
      // A refusal usually means the list is out of date: a colleague took the task a moment ago.
      await refresh()
      toast.error(actionMessage(error))
    },
  })
  const move = useMutation({
    mutationFn: (status: 'open' | 'in-progress' | 'done') => setTaskStatus(unitId, task?.id ?? '', status, { own: !manages }),
    ...outcome((moved) => `${moved.title}: ${STATUS[moved.status].label.toLowerCase()}`),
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
        : [...(task.status === 'open' ? [{ status: 'in-progress' as const, label: 'Start' }] : []), { status: 'done' as const, label: 'Mark as done' }]
  const stayHref = task?.stay ? linkTo('reservations', { record: task.stay.id }) : null

  return (
    <RecordDrawer
      open={open}
      onOpenChange={(next) => (next ? undefined : onClose())}
      title={task?.title ?? 'Task'}
      subtitle={task ? whereOf(task, placeLabel) : undefined}
      chip={task ? <StatusChip tone={STATUS[task.status].tone} label={STATUS[task.status].label} /> : undefined}
      status={loading ? 'loading' : task ? 'ready' : 'empty'}
      empty={{ title: 'Task not on the list', description: 'It may have been taken by a colleague, or finished more than a week ago.' }}
      summary={
        task ? (
          <div className="space-y-4">
            {task.overdue ? <StatusChip tone="bad" label={`Overdue since ${formatDateTime(task.dueAt)}`} /> : null}
            {task.detail ? <p className="text-base text-foreground">{task.detail}</p> : null}
            <SummaryFacts
              facts={[
                ...(placeLabel && task.room ? [{ label: placeLabel, value: task.room.number }] : []),
                { label: 'Assigned to', value: task.mine ? 'You' : (task.assigneeName ?? 'Nobody yet') },
                { label: 'Priority', value: PRIORITY[task.priority].label },
                { label: 'Due', value: formatDateTime(task.dueAt) },
                { label: 'Added', value: formatDateTime(task.createdAt) },
                { label: 'Comes from', value: task.source === 'manual' ? 'Added by hand' : wordsOf(task.source) },
                ...(task.completedAt ? [{ label: 'Done', value: formatDateTime(task.completedAt) }] : []),
                ...(task.cancelledAt ? [{ label: 'Cancelled', value: formatDateTime(task.cancelledAt) }] : []),
                ...(task.cancellationReason ? [{ label: 'Reason', value: task.cancellationReason }] : []),
              ]}
            />
            {task.stay && stayHref ? (
              <p className="text-sm">
                <Link to={stayHref} className="font-medium text-foreground underline underline-offset-4">
                  Asked for reservation {task.stay.code}
                </Link>
              </p>
            ) : null}
            {manages && isToDo(task) && staff.data ? (
              <SelectField
                label="Assign to"
                value={task.assigneeId ?? NOBODY}
                onChange={(value) => assign.mutate(value === NOBODY ? null : value)}
                options={[{ value: NOBODY, label: 'Nobody: offered to the department' }, ...staff.data.map((entry) => ({ value: entry.staffMemberId, label: entry.name }))]}
                placeholder="Choose someone"
                hint="A task nobody has is offered to everyone of its department; whoever starts it has it."
              />
            ) : null}
            {cancelling && isToDo(task) ? (
              <div className="grid gap-1.5">
                <Label htmlFor="task-cancel-reason">Why is it cancelled?</Label>
                <Textarea id="task-cancel-reason" rows={2} maxLength={200} value={reason} onChange={(event) => setReason(event.target.value)} />
                <p className="text-sm text-muted-foreground">A cancelled task does not come back. For a task that was only finished too soon, use "Open again".</p>
                <div className="flex flex-wrap gap-2">
                  <Button variant="destructive" disabled={busy || reason.trim().length === 0} onClick={() => cancel.mutate()} className="max-md:h-11">
                    Cancel the task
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
        task && may('edit', 'tasks') && (steps.length > 0 || (manages && isToDo(task))) ? (
          <div className="flex flex-wrap gap-2">
            {manages && isToDo(task) && !cancelling ? (
              <Button variant="ghost" disabled={busy} onClick={() => setCancelling(true)} className="max-md:h-11">
                Cancel task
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

const DUE = [
  { value: '2', label: 'In 2 hours' },
  { value: '8', label: 'By the end of the shift' },
  { value: '24', label: 'Tomorrow' },
  { value: '72', label: 'In 3 days' },
  { value: '168', label: 'In a week' },
]
const taskSchema = z.object({
  title: z.string().trim().min(3, 'Say in a few words what has to be done.').max(80, 'Keep it under 80 characters.'),
  department: z.string().min(1, 'Choose a department.'),
  priority: z.enum(['low', 'normal', 'high']),
  due: z.string(),
})
type TaskValues = z.infer<typeof taskSchema>

function AddTask({ open, departments, onOpenChange }: { open: boolean; departments: readonly string[]; onOpenChange: (open: boolean) => void }) {
  const { unitId } = useUnit()
  const queryClient = useQueryClient()
  const form = useForm<TaskValues>({ resolver: zodResolver(taskSchema), defaultValues: { title: '', department: '', priority: 'normal', due: '8' } })
  const errors = form.formState.errors
  const [department, priority, due] = useWatch({ control: form.control, name: ['department', 'priority', 'due'] })
  // One id for as long as the form stays open: sent twice, it makes one task.
  const [requestId, setRequestId] = useState(() => crypto.randomUUID())
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Add task"
      description={`The task joins the list, offered to its department until someone takes it. ${countOf(departments.length, 'department')} to choose from.`}
      submitLabel="Add task"
      form={form}
      onSubmit={async (values) => {
        const task = await addTask({ unitId, clientRequestId: requestId, title: values.title, department: values.department, priority: values.priority, dueInHours: Number(values.due) })
        setRequestId(crypto.randomUUID())
        await queryClient.invalidateQueries({ queryKey: ['unit', unitId] })
        toast.success(`Task added, due ${formatDateTime(task.dueAt)}`)
      }}
    >
      <Field label="What has to be done?" error={errors.title?.message}>
        {(control) => <Input {...control} autoComplete="off" className="max-md:h-11" {...form.register('title')} />}
      </Field>
      <SelectField label="Department" value={department} onChange={(value) => form.setValue('department', value, { shouldValidate: form.formState.isSubmitted })} options={departments.map((entry) => ({ value: entry, label: entry }))} error={errors.department?.message} />
      <SelectField label="Priority" value={priority} onChange={(value) => form.setValue('priority', value as TaskValues['priority'])} options={Object.entries(PRIORITY).map(([value, entry]) => ({ value, label: entry.label }))} />
      <SelectField label="Due" value={due} onChange={(value) => form.setValue('due', value)} options={DUE} />
    </FormDialog>
  )
}
