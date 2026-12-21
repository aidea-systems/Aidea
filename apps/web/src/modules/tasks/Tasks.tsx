import { zodResolver } from '@hookform/resolvers/zod'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { MessageSquarePlus, Plus } from 'lucide-react'
import { useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { toast } from 'sonner'
import { z } from 'zod'

import type { TasksConfig } from '@/core/packs'
import { demoNow, formatAge, formatDateTime } from '@/core/format'
import { DataTable, EmptyState, KpiCard, PageHeader, StatusChip, type DataTableColumn } from '@/design/patterns'
import { Button } from '@/design/ui/button'
import { Input } from '@/design/ui/input'
import { addTask, listHandovers, listTasks, type TaskListView, type TaskView } from '@/data/repositories'

import { Field, FormDialog, ModuleTabs, SelectField, TASK_PRIORITY, TASK_STATUS, TaskDrawer, countOf, define, isTaskToDo, loadError, statusOf, taskWhere, useRecordParam, useUnit, type TaskPlace } from '../shared'
import { Handover, HandoverDialog } from './Handover'
import { RequestTypes } from './RequestTypes'

const SOURCE = 'Tasks and handover notes entered here'
/** How often the list is read again, so that a task someone added is on the screen without a reload. */
const REFRESH_MS = 10_000
type TasksQuery = { data?: TaskListView; isPending: boolean; isError: boolean; refetch: () => unknown }

/**
 * Tasks (spec 8.3), on the tasks of the server (ADR 0028).
 *
 * The original has four tabs: tasks, checklists, incidents and the shift
 * handover. Tasks and the handover have a backend, so those two are here,
 * and the cards for checklists and incidents are left out with their tabs.
 *
 * A handover note belongs to a department (`./Handover`): a reader gets
 * their own department's, and whoever runs the unit all of them. Anyone
 * who has this screen may write one and mark one as read.
 *
 * A third tab is not the original's: "Request types", the unit's own list
 * of what guests ask for often (`./RequestTypes`), for whoever runs the
 * unit.
 *
 * Who reads what follows the role. Someone who may add a task hands work
 * out and sees every task of the unit. Everyone else does the work and sees
 * their own: what is given to the staff member they are linked to, and what
 * their department has that nobody took yet. Starting or finishing one of
 * those makes it theirs.
 *
 * Not in the original: the place a task is for (`place`, with the pack's
 * word for it), giving a task to someone, cancelling one with a reason, and
 * a fourth priority, Urgent. `departments` are the departments of the
 * application a task can go to; the original offered those some task
 * already had. The drawer is shared with Maintenance (`../shared/TaskDrawer`).
 */
export function Tasks({ config, departments, place }: { config: TasksConfig; departments: readonly string[]; place?: TaskPlace }) {
  const { unitId, unitName, labelOf, may } = useUnit()
  const [recordId, setRecord] = useRecordParam()
  const [dialog, setDialog] = useState<'task' | 'handover' | null>(null)
  const canAdd = may('create', 'tasks')
  const canWrite = may('edit', 'tasks')
  // Whoever runs the unit keeps its list of request types; the reception picks from it.
  const keepsList = may('manage', 'tasks')

  const tasks = useQuery({ queryKey: ['unit', unitId, 'tasks', canAdd], queryFn: () => listTasks(unitId, { all: canAdd }), refetchInterval: REFRESH_MS })
  const handovers = useQuery({ queryKey: ['unit', unitId, 'handovers'], queryFn: () => listHandovers(unitId), refetchInterval: REFRESH_MS })

  const rows = tasks.data?.tasks ?? []
  const now = demoNow()
  const open = rows.filter(isTaskToDo)
  const mine = open.filter((task) => task.mine)
  const overdue = open.filter((task) => task.overdue)
  const offered = [...new Set([...departments, ...rows.map((task) => task.department)])].sort()
  const unread = (handovers.data?.notes ?? []).filter((note) => !note.acknowledgedBy)
  // The departments a note can be for: the reader's own, or the application's for someone who runs the unit.
  const writesFor = handovers.data ? (handovers.data.writesFor === 'all' ? departments : handovers.data.writesFor) : undefined
  // Only once the notes are here: who the reader may write for comes with them.
  const write = canWrite && writesFor && writesFor.length > 0 ? () => setDialog('handover') : undefined

  return (
    <div data-slot="tasks" className="space-y-6">
      <PageHeader
        title={labelOf('tasks', 'Tasks')}
        context={unitName}
        primaryAction={
          canAdd ? (
            <Button onClick={() => setDialog('task')} className="max-md:h-11">
              <Plus aria-hidden />
              Add task
            </Button>
          ) : undefined
        }
        menu={canAdd && write ? [{ label: 'Write a handover note', icon: MessageSquarePlus, onSelect: write }] : undefined}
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
        <KpiCard
          label="Handover notes unread"
          value={handovers.data ? String(unread.length) : undefined}
          status={statusOf(handovers)}
          error={loadError('The handover notes', handovers)}
          definition={define('Handover notes the shift that took over has not marked as read.', SOURCE, now, handovers.data?.writesFor === 'all' ? 'Every department of this unit.' : 'Your own department.')}
        />
      </div>

      <ModuleTabs
        label="Task views"
        tabs={[
          {
            id: 'tasks',
            label: 'Tasks',
            count: mine.length,
            content:
              tasks.data && !tasks.data.linked ? (
                <EmptyState
                  title="You are not listed as staff here"
                  description="Your sign-in is not linked to a staff member of this unit, so no task can be given to you or taken by you. Ask an owner to link it under Users and roles."
                />
              ) : (
                <TaskList tasks={tasks} departments={offered} place={place} canAdd={canAdd} onOpen={setRecord} selected={recordId} />
              ),
          },
          { id: 'handover', label: 'Handover', count: unread.length, content: <Handover notes={handovers} onWrite={write} /> },
          ...(keepsList ? [{ id: 'request-types', label: 'Request types', content: <RequestTypes departments={departments} /> }] : []),
        ]}
      />

      <TaskDrawer key={recordId ?? 'none'} task={rows.find((task) => task.id === recordId)} open={recordId !== null} loading={tasks.isPending} place={place} module="tasks" onClose={() => setRecord(null)} />
      {canAdd ? <AddTask open={dialog === 'task'} departments={departments} onOpenChange={(next) => setDialog(next ? 'task' : null)} /> : null}
      {write && writesFor ? <HandoverDialog key={writesFor.join('|')} open={dialog === 'handover'} shifts={config.handoverShifts} departments={writesFor} onOpenChange={(next) => setDialog(next ? 'handover' : null)} /> : null}
    </div>
  )
}

function TaskList({ tasks, departments, place, canAdd, onOpen, selected }: { tasks: TasksQuery; departments: string[]; place: TaskPlace | undefined; canAdd: boolean; onOpen: (id: string) => void; selected: string | null }) {
  const now = demoNow()
  // The reader's own open tasks come first; the server already puts what is to do before the rest, the soonest due on top.
  const rows = [...(tasks.data?.tasks ?? [])].sort((a, b) => Number(!isTaskToDo(a)) - Number(!isTaskToDo(b)) || Number(b.mine) - Number(a.mine))
  const columns: DataTableColumn<TaskView>[] = [
    {
      id: 'task',
      header: 'Task',
      sortValue: (task) => task.title,
      cell: (task) => (
        <span className="block min-w-0">
          <span className="block truncate font-medium text-foreground">{task.detail ? `${task.title}: ${task.detail}` : task.title}</span>
          <span className="block truncate text-sm text-muted-foreground">{taskWhere(task, place)}</span>
        </span>
      ),
    },
    { id: 'assignee', header: 'Assigned to', hideOnPhone: true, sortValue: (task) => task.assigneeName, cell: (task) => (task.mine ? <StatusChip tone="accent" label="You" /> : (task.assigneeName ?? <span className="text-muted-foreground">Nobody yet</span>)) },
    { id: 'priority', header: 'Priority', hideOnPhone: true, sortValue: (task) => TASK_PRIORITY[task.priority].rank, cell: (task) => TASK_PRIORITY[task.priority].label },
    { id: 'due', header: 'Due', sortValue: (task) => task.dueAt, cell: (task) => (task.overdue ? <StatusChip tone="bad" label={`Overdue, ${formatAge(task.dueAt, now)}`} /> : <span className={isTaskToDo(task) ? undefined : 'text-muted-foreground'}>{formatDateTime(task.dueAt)}</span>) },
    { id: 'status', header: 'Status', sortValue: (task) => task.status, cell: (task) => <StatusChip tone={TASK_STATUS[task.status].tone} label={TASK_STATUS[task.status].label} /> },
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
        { id: 'status', label: 'Status', options: [{ value: 'overdue', label: 'Overdue' }, ...Object.entries(TASK_STATUS).map(([value, entry]) => ({ value, label: entry.label }))], matches: (task, value) => (value === 'overdue' ? task.overdue : task.status === value) },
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
  priority: z.enum(['low', 'normal', 'high', 'urgent']),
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
      <SelectField label="Priority" value={priority} onChange={(value) => form.setValue('priority', value as TaskValues['priority'])} options={Object.entries(TASK_PRIORITY).map(([value, entry]) => ({ value, label: entry.label }))} />
      <SelectField label="Due" value={due} onChange={(value) => form.setValue('due', value)} options={DUE} />
    </FormDialog>
  )
}
