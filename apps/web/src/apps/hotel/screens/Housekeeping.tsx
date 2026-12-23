import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query'
import { format } from 'date-fns'
import { ArrowLeft, CircleCheck, PackageSearch, Play, SprayCan, TriangleAlert } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'

import { demoNow, formatDate, formatNumber, formatTime, ratio } from '@/core/format'
import { DataTable, KpiCard, PageHeader, RecordDrawer, StatusChip, SummaryFacts, type DataTableColumn } from '@/design/patterns'
import { Button } from '@/design/ui/button'
import { Label } from '@/design/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/design/ui/select'
import { Textarea } from '@/design/ui/textarea'
import {
  assignHousekeepingTask,
  completeHousekeepingTask,
  completeMyRoom,
  getHousekeepingBoard,
  getMyRooms,
  inspectHousekeepingTask,
  startHousekeepingTask,
  startMyRoom,
  type HousekeepingBoardView,
  type HousekeepingStaffView,
  type HousekeepingTaskView,
} from '@/data/repositories'
import { ModuleTabs, Panel, SelectField, actionMessage, countOf, define, loadError, percentOrDash, statusOf, useRecordParam, useUnit } from '@/modules/shared'

import { ReportIssue } from '../components/Faults'
import { FoundItemDialog, LostFound } from '../components/LostFound'
import { MinibarButton, MinibarRound } from '../components/Minibar'

import { ROOM_STATUS, TASK_STATUS, TASK_STATUSES, TASK_TYPE } from '../lib/labels'

const SOURCE = 'Housekeeping tasks, written when a room becomes dirty'
const ALL = 'all'
const NONE = 'none'
const isOpen = (task: HousekeepingTaskView) => task.status === 'pending' || task.status === 'in-progress'

/**
 * Housekeeping (spec 8.4). Whoever may approve sees the supervisor board: rooms
 * by cleaning status, assign and inspect. A room attendant sees "My rooms", the
 * rooms given to the staff member their sign-in is linked to (ADR 0026,
 * decision 17). The original's own rule.
 */
export function Housekeeping() {
  const { may } = useUnit()
  return may('approve', 'housekeeping') ? <SupervisorBoard /> : <MyRooms />
}

/**
 * The supervisor board. Rooms by cleaning status, give a room to someone, say
 * that it is cleaned, inspect it.
 *
 * Trimmed to what this system records so far (ADR 0024, "Housekeeping:
 * cleaning tasks"):
 *
 * - Every clean is a departure clean. How often an occupied room is cleaned
 *   is the hotel's own rule, and it is not decided yet.
 * - No checklist, no room standard and no consumables: the task's drawer has
 *   no tabs.
 * - The board can also start a room and mark it as cleaned: two buttons the
 *   original's board does not have, because there only the attendant presses
 *   them. Here an attendant without a sign-in has nobody else to do it.
 * - An attendant has a name and no job title: the server holds none.
 *
 * A room appears here when it becomes dirty (a guest leaves it, it comes back
 * into service) and stays until it is cleaned; "Mark as clean" in a room's own
 * drawer finishes it here too.
 */
function SupervisorBoard() {
  const { unitId, unitName, labelOf, may } = useUnit()
  const [recordId, setRecord] = useRecordParam()
  const [floor, setFloor] = useState(ALL)
  const [attendant, setAttendant] = useState(ALL)
  const board = useQuery({ queryKey: ['unit', unitId, 'housekeeping'], queryFn: () => getHousekeepingBoard(unitId) })
  const all = board.data?.tasks ?? []
  const staff = board.data?.staff ?? []
  const now = demoNow()
  const day = board.data?.date ?? now
  const kpi = { status: statusOf(board), error: loadError('The rooms to clean', board) }
  const finished = all.filter((task) => !isOpen(task)).length
  const waiting = all.filter((task) => task.priority && isOpen(task))
  const floors = [...new Set(all.map((task) => task.floor))].sort((a, b) => a - b)
  const shown = all.filter((task) => (floor === ALL || String(task.floor) === floor) && (attendant === ALL || (attendant === NONE ? !task.assigneeId : task.assigneeId === attendant)))
  const selected = all.find((task) => task.id === recordId)
  const complete = 'Every room still to clean, whatever day it is from, and the rooms finished or inspected today. Departure cleans only.'

  return (
    <div data-slot="housekeeping-board" className="space-y-6">
      <PageHeader title={labelOf('housekeeping', 'Housekeeping')} context={`${unitName} · ${format(day, 'EEEE')} ${formatDate(day)}`} />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard
          label="Rooms to clean today"
          value={board.data ? formatNumber(all.length) : undefined}
          {...kpi}
          definition={define('Rooms on the housekeeping list of today. A room is added when it becomes dirty: a guest checks out or is moved out of it, or it comes back into service.', SOURCE, now, complete)}
          footer={board.data ? <p className="text-sm text-muted-foreground">{countOf(all.filter(isOpen).length, 'room')} still to clean</p> : undefined}
        />
        <KpiCard
          label="Finished"
          value={board.data ? percentOrDash(ratio(finished, all.length)) : undefined}
          {...kpi}
          definition={define('Rooms cleaned, inspected or waiting for the inspection, as a share of the rooms on the list.', SOURCE, now, complete)}
          footer={board.data ? <p className="text-sm text-muted-foreground">{`${finished} of ${countOf(all.length, 'room')}`}</p> : undefined}
        />
        <KpiCard
          label="To inspect"
          value={board.data ? formatNumber(all.filter((task) => task.status === 'done').length) : undefined}
          {...kpi}
          definition={define('Rooms that were cleaned and that nobody has looked at yet. They are ready for a guest all the same: an inspection is recorded, not required.', SOURCE, now, complete)}
        />
        <KpiCard
          label="Priority rooms waiting"
          value={board.data ? formatNumber(waiting.length) : undefined}
          {...kpi}
          definition={define('Rooms still to clean that a guest is due into today, or was due into earlier and has not come.', `${SOURCE}; arrivals from the reservations`, now, complete)}
          footer={board.data ? <p className="text-sm text-muted-foreground">{`${countOf(all.filter((task) => isOpen(task) && !task.assigneeId).length, 'room')} not assigned`}</p> : undefined}
        />
      </div>

      <ModuleTabs
        label="Housekeeping views"
        tabs={[
          {
            id: 'board',
            label: 'Board',
            content: (
              <Panel
                title="Rooms by cleaning status"
                description={board.data ? `${countOf(shown.length, 'room')} shown` : undefined}
                status={statusOf(board) ?? (all.length === 0 ? 'empty' : undefined)}
                empty={{ title: 'No rooms to clean', description: 'A room appears here when its guest checks out, and stays until it is cleaned.' }}
                error={loadError('The rooms to clean', board)}
                aside={
                  <div className="flex flex-wrap items-end gap-2">
                    <div className="grid gap-1">
                      <Label htmlFor="board-floor" className="sr-only">
                        Floor
                      </Label>
                      <Select value={floor} onValueChange={setFloor}>
                        <SelectTrigger id="board-floor" size="sm" className="min-w-32 max-md:h-11">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={ALL}>Every floor</SelectItem>
                          {floors.map((entry) => (
                            <SelectItem key={entry} value={String(entry)}>{`Floor ${entry}`}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="grid gap-1">
                      <Label htmlFor="board-attendant" className="sr-only">
                        Attendant
                      </Label>
                      <Select value={attendant} onValueChange={setAttendant}>
                        <SelectTrigger id="board-attendant" size="sm" className="min-w-44 max-md:h-11">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={ALL}>Every attendant</SelectItem>
                          <SelectItem value={NONE}>Not assigned</SelectItem>
                          {staff.map((entry) => (
                            <SelectItem key={entry.id} value={entry.id}>
                              {entry.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                }
              >
                <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
                  {TASK_STATUSES.map((status) => {
                    const column = shown.filter((task) => task.status === status)
                    return (
                      <section key={status} data-slot="board-column" data-status={status} aria-label={TASK_STATUS[status].label} className="min-w-0 space-y-2">
                        <h3 className="flex items-center justify-between gap-2 text-sm font-semibold text-foreground">
                          <StatusChip tone={TASK_STATUS[status].tone} label={TASK_STATUS[status].label} />
                          <span className="text-muted-foreground">{column.length}</span>
                        </h3>
                        {column.length === 0 ? (
                          <p className="rounded-md border border-dashed border-border px-3 py-4 text-sm text-muted-foreground">No rooms</p>
                        ) : (
                          <ul className="max-h-[30rem] space-y-2 overflow-y-auto pr-1">
                            {column.map((task) => (
                              <li key={task.id}>
                                <BoardCard task={task} selected={task.id === recordId} onOpen={() => setRecord(task.id)} />
                              </li>
                            ))}
                          </ul>
                        )}
                      </section>
                    )
                  })}
                </div>
              </Panel>
            ),
          },
          { id: 'attendants', label: 'Attendants', count: board.data ? staff.length : undefined, content: <Workload board={board} /> },
          { id: 'lost-found', label: 'Lost and found', content: <LostFound canEdit={may('edit', 'housekeeping')} /> },
        ]}
      />

      <TaskDrawer key={selected?.id ?? 'none'} task={selected} open={recordId !== null} loading={board.isPending} staff={staff} onClose={() => setRecord(null)} />
    </div>
  )
}

function BoardCard({ task, selected, onOpen }: { task: HousekeepingTaskView; selected: boolean; onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      data-slot="board-card"
      aria-label={`Room ${task.roomNumber}, ${TASK_TYPE[task.type]}, ${task.assigneeName ?? 'not assigned'}`}
      aria-current={selected ? 'true' : undefined}
      className={`block w-full min-w-0 rounded-md border bg-surface px-3 py-2 text-left hover:bg-surface-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring max-md:min-h-11 ${selected ? 'border-primary' : 'border-border'}`}
    >
      <span className="flex items-center justify-between gap-2">
        <span className="text-base font-semibold text-foreground">{task.roomNumber}</span>
        {task.priority && isOpen(task) ? <StatusChip tone="warn" label="Guest due" size="sm" /> : null}
      </span>
      <span className="block truncate text-sm text-muted-foreground">{`${TASK_TYPE[task.type]} · ${task.assigneeName ?? 'Not assigned'}`}</span>
    </button>
  )
}

function TaskDrawer({ task, open, loading, staff, onClose }: { task: HousekeepingTaskView | undefined; open: boolean; loading: boolean; staff: HousekeepingStaffView[]; onClose: () => void }) {
  const { unitId, may } = useUnit()
  const queryClient = useQueryClient()
  const canEdit = may('edit', 'housekeeping')
  const canInspect = may('approve', 'housekeeping')
  const [issue, setIssue] = useState('')
  // The board, and the rooms and the front desk, which show the same room's status.
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['unit', unitId] })
  const run = (action: () => Promise<HousekeepingTaskView>, said: (done: HousekeepingTaskView) => string) => ({
    mutationFn: action,
    onSuccess: async (done: HousekeepingTaskView) => {
      await refresh()
      toast.success(said(done))
    },
    onError: (error: unknown) => toast.error(actionMessage(error)),
  })
  const assign = useMutation({
    mutationFn: (staffMemberId: string | null) => assignHousekeepingTask(unitId, task?.id ?? '', staffMemberId),
    onSuccess: async (done) => {
      await refresh()
      toast.success(done.assigneeName ? `Room ${done.roomNumber} assigned to ${done.assigneeName}` : `Room ${done.roomNumber} is not assigned`)
    },
    onError: (error) => toast.error(actionMessage(error)),
  })
  const start = useMutation(run(() => startHousekeepingTask(unitId, task?.id ?? ''), (done) => `Room ${done.roomNumber} is being cleaned`))
  const finish = useMutation(run(() => completeHousekeepingTask(unitId, task?.id ?? '', issue), (done) => `Room ${done.roomNumber} is clean and ready for a guest`))
  const inspect = useMutation(run(() => inspectHousekeepingTask(unitId, task?.id ?? ''), (done) => `Room ${done.roomNumber} is inspected`))
  const busy = assign.isPending || start.isPending || finish.isPending || inspect.isPending
  const status = task ? TASK_STATUS[task.status] : undefined

  return (
    <RecordDrawer
      open={open}
      onOpenChange={(next) => (next ? undefined : onClose())}
      title={task ? `Room ${task.roomNumber}` : 'Room'}
      subtitle={task ? `${TASK_TYPE[task.type]} · ${task.roomTypeName} · floor ${task.floor}` : undefined}
      chip={status ? <StatusChip tone={status.tone} label={status.label} /> : undefined}
      status={!open ? 'ready' : loading ? 'loading' : task ? 'ready' : 'error'}
      error={{ title: 'Room not on the list', message: 'It may have been inspected on an earlier day, which takes it off the housekeeping list of today.' }}
      summary={
        task ? (
          <div className="space-y-4">
            {task.priority && isOpen(task) ? <StatusChip tone="warn" label="A guest is due into this room" /> : null}
            <SummaryFacts
              facts={[
                { label: 'Attendant', value: task.assigneeName ?? 'Not assigned' },
                { label: 'Room status', value: ROOM_STATUS[task.roomStatus].label },
                { label: 'Started', value: task.startedAt ? formatTime(task.startedAt) : 'Not yet' },
                { label: 'Finished', value: task.completedAt ? formatTime(task.completedAt) : 'Not yet' },
                ...(task.inspectedAt ? [{ label: 'Inspected', value: formatTime(task.inspectedAt) }] : []),
                ...(task.issue ? [{ label: 'Issue reported', value: task.issue }] : []),
              ]}
            />
            {canEdit && isOpen(task) ? (
              <>
                <SelectField
                  label="Assign to"
                  value={task.assigneeId ?? NONE}
                  onChange={(value) => assign.mutate(value === NONE ? null : value)}
                  options={[{ value: NONE, label: 'Nobody' }, ...staff.map((entry) => ({ value: entry.id, label: `${entry.name} · ${countOf(entry.open, 'room')} to clean` }))]}
                  placeholder="Choose an attendant"
                  hint="A name on the board: the people who work at this property, from the organization's staff."
                />
                <div className="grid gap-1.5">
                  <Label htmlFor="task-issue">Something to report</Label>
                  <Textarea id="task-issue" rows={2} maxLength={500} value={issue} onChange={(event) => setIssue(event.target.value)} />
                  <p className="text-sm text-muted-foreground">Optional: a broken lamp, something left behind. It is kept with the clean when the room is marked as cleaned.</p>
                </div>
              </>
            ) : null}
          </div>
        ) : undefined
      }
      actions={
        task && canEdit && isOpen(task) ? (
          <>
            {task.status === 'pending' ? (
              <Button variant="outline" onClick={() => start.mutate()} disabled={busy} className="max-md:h-11 max-md:flex-1">
                <Play aria-hidden />
                Start
              </Button>
            ) : null}
            <Button onClick={() => finish.mutate()} disabled={busy} className="max-md:h-11 max-md:flex-1">
              <SprayCan aria-hidden />
              Mark as cleaned
            </Button>
          </>
        ) : task && canInspect && task.status === 'done' ? (
          <Button onClick={() => inspect.mutate()} disabled={busy} className="max-md:h-11 max-md:flex-1">
            <CircleCheck aria-hidden />
            Mark as inspected
          </Button>
        ) : undefined
      }
    />
  )
}

function Workload({ board }: { board: UseQueryResult<HousekeepingBoardView> }) {
  const columns: DataTableColumn<HousekeepingStaffView>[] = [
    { id: 'name', header: 'Attendant', sortValue: (entry) => entry.name, cell: (entry) => <span className="font-medium text-foreground">{entry.name}</span> },
    { id: 'open', header: 'To clean', align: 'right', sortValue: (entry) => entry.open, cell: (entry) => entry.open },
    { id: 'finished', header: 'Finished', align: 'right', sortValue: (entry) => entry.finished, cell: (entry) => entry.finished },
    {
      id: 'share',
      header: 'Done',
      align: 'right',
      hideOnPhone: true,
      definition: define('Rooms finished today as a share of the rooms given to the attendant.', SOURCE, demoNow(), 'An attendant without rooms today shows a dash.'),
      sortValue: (entry) => ratio(entry.finished, entry.open + entry.finished) ?? -1,
      cell: (entry) => percentOrDash(ratio(entry.finished, entry.open + entry.finished)),
    },
  ]
  return (
    <DataTable
      label="Workload by attendant"
      rows={board.data?.staff ?? []}
      columns={columns}
      getRowId={(entry) => entry.id}
      initialSort={{ columnId: 'open', direction: 'desc' }}
      pageSize={15}
      status={statusOf(board)}
      error={loadError('The attendants', board)}
      empty={{ title: 'Nobody works at this property yet', description: 'The people a room can be given to are the staff of this property, kept in the organization.' }}
    />
  )
}

/* ------------------------------------------------------------------ */
/* My rooms: the attendant's phone view                                 */
/* ------------------------------------------------------------------ */

/**
 * The original's "My rooms", trimmed to what this system records: no
 * checklist and no consumables, so a room is started and then marked as
 * cleaned, with a line for anything the clean found. "Report an issue" is
 * as built: a fault in the room goes to maintenance (ADR 0028, "Faults").
 * "Found an item" is as built too, and offers her own rooms of today: she may
 * not read every room of the property. Added: the minibars of the rooms
 * leaving today, and "Minibar" in a room being cleaned (ADR 0025). Every clean is a departure clean.
 */
function MyRooms() {
  const { unitId, unitName } = useUnit()
  const [taskId, setTask] = useRecordParam('task')
  const [finding, setFinding] = useState(false)
  const rooms = useQuery({ queryKey: ['unit', unitId, 'housekeeping', 'mine'], queryFn: () => getMyRooms(unitId) })
  const mine = rooms.data?.tasks ?? []
  const open = mine.filter(isOpen)
  const finished = mine.filter((task) => !isOpen(task))
  const task = mine.find((entry) => entry.id === taskId)
  const places = [...new Map(mine.map((entry) => [entry.roomId, { id: entry.roomId, number: entry.roomNumber }])).values()]
  const day = rooms.data?.date ?? demoNow()
  const who = rooms.data?.staffMember

  if (taskId !== null) {
    return (
      <div data-slot="my-rooms" className="mx-auto max-w-xl space-y-4">
        <button type="button" onClick={() => setTask(null)} className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline max-md:min-h-11">
          <ArrowLeft aria-hidden className="size-4" />
          My rooms
        </button>
        {task ? (
          <RoomTask key={task.id} task={task} next={open.find((entry) => entry.id !== task.id)} onOpen={setTask} />
        ) : (
          <Panel title="Room" status={statusOf(rooms) ?? 'error'} error={rooms.isError ? loadError('The room', rooms) : { title: 'This room is not on your list', message: 'It may have been given to someone else. Go back to see your rooms.' }}>
            {null}
          </Panel>
        )}
      </div>
    )
  }

  return (
    <div data-slot="my-rooms" className="mx-auto max-w-xl space-y-4">
      <PageHeader title="My rooms" context={`${unitName}${who ? ` · ${who.name}` : ''} · ${format(day, 'EEEE')} ${formatDate(day)}`} />
      {rooms.data && !who ? (
        <Panel title="To clean" status="empty" empty={{ title: 'You are not listed as staff here', description: 'Your sign-in is not linked to a staff member of this property, so no room can be given to you. Ask an owner to link you under Administration, Users and roles.' }}>
          {null}
        </Panel>
      ) : (
        <Panel
          title="To clean"
          description={rooms.data ? `${countOf(open.length, 'room')} left · ${finished.length} finished` : undefined}
          status={statusOf(rooms) ?? (open.length === 0 ? 'empty' : undefined)}
          empty={finished.length > 0 ? { title: 'Every room is finished', description: 'Nothing is left on your list for today.' } : { title: 'No rooms on your list', description: 'The supervisor assigns rooms in the morning. They appear here at once.' }}
          error={loadError('Your rooms', rooms)}
        >
          <ul className="space-y-2">
            {open.map((entry) => (
              <li key={entry.id}>
                <MyRoom task={entry} onOpen={() => setTask(entry.id)} />
              </li>
            ))}
          </ul>
        </Panel>
      )}
      <MinibarRound />
      {finished.length > 0 ? (
        <Panel title="Finished today" description={countOf(finished.length, 'room')}>
          <ul className="space-y-2">
            {finished.map((entry) => (
              <li key={entry.id}>
                <MyRoom task={entry} onOpen={() => setTask(entry.id)} />
              </li>
            ))}
          </ul>
        </Panel>
      ) : null}
      <Button variant="outline" onClick={() => setFinding(true)} className="h-11 w-full">
        <PackageSearch aria-hidden />
        Found an item
      </Button>
      <FoundItemDialog open={finding} onOpenChange={setFinding} rooms={places} />
    </div>
  )
}

function MyRoom({ task, onOpen }: { task: HousekeepingTaskView; onOpen: () => void }) {
  const status = TASK_STATUS[task.status]
  return (
    <button
      type="button"
      onClick={onOpen}
      data-slot="my-room"
      data-status={task.status}
      aria-label={`Room ${task.roomNumber}, ${TASK_TYPE[task.type]}, ${status.label}`}
      className="flex min-h-16 w-full min-w-0 items-center justify-between gap-3 rounded-md border border-border bg-surface px-4 py-3 text-left hover:bg-surface-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
    >
      <span className="min-w-0">
        <span className="block text-lg font-semibold text-foreground">{`Room ${task.roomNumber}`}</span>
        <span className="block truncate text-sm text-muted-foreground">{`${TASK_TYPE[task.type]} · ${task.roomTypeName}`}</span>
      </span>
      <span className="flex shrink-0 flex-col items-end gap-1">
        <StatusChip tone={status.tone} label={status.label} size="sm" />
        {task.priority && isOpen(task) ? <StatusChip tone="warn" label="Arrival today" size="sm" /> : null}
      </span>
    </button>
  )
}

/** One room: start, then cleaned, with anything the clean found. */
function RoomTask({ task, next, onOpen }: { task: HousekeepingTaskView; next: HousekeepingTaskView | undefined; onOpen: (id: string | null) => void }) {
  const { unitId, linkTo } = useUnit()
  const queryClient = useQueryClient()
  const [issue, setIssue] = useState('')
  const [reporting, setReporting] = useState(false)
  const [finding, setFinding] = useState(false)
  // A fault is a task for maintenance: reported only where tasks are switched on for the property.
  const canReport = linkTo('tasks') !== null
  // The room's state moves with the task: Rooms and the front desk read it again too.
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['unit', unitId] })
  const start = useMutation({ mutationFn: () => startMyRoom(unitId, task.id), onSuccess: refresh, onError: (error) => toast.error(actionMessage(error)) })
  const complete = useMutation({
    mutationFn: () => completeMyRoom(unitId, task.id, issue),
    onSuccess: async (done) => {
      await refresh()
      toast.success(`Room ${done.roomNumber} is clean`)
    },
    onError: (error) => toast.error(actionMessage(error)),
  })

  const place = { id: task.roomId, number: task.roomNumber }
  // A thing is also found once the room is finished, so the button stands on both views of it.
  const found = (
    <>
      <Button variant="outline" onClick={() => setFinding(true)} className="h-11 w-full">
        <PackageSearch aria-hidden />
        Found an item
      </Button>
      <FoundItemDialog open={finding} onOpenChange={setFinding} roomId={task.roomId} rooms={[place]} />
    </>
  )

  if (!isOpen(task)) {
    return (
      <div data-slot="room-done" className="space-y-4">
        <div className="flex flex-col items-center gap-2 rounded-lg border border-border bg-surface px-4 py-6 text-center">
          <CircleCheck aria-hidden className="size-10 text-good" />
          <h1 className="text-xl font-semibold text-foreground">{`Room ${task.roomNumber} is done`}</h1>
          <p className="text-base text-muted-foreground">{task.status === 'done' ? 'Cleaned. The supervisor inspects it next.' : 'The room is clean and inspected: ready for a guest.'}</p>
          {task.completedAt ? <p className="text-sm text-muted-foreground">{`Finished at ${formatTime(task.completedAt)}`}</p> : null}
          {task.issue ? <p className="text-sm text-muted-foreground">{`Noted: ${task.issue}`}</p> : null}
        </div>
        {next ? (
          <Button onClick={() => onOpen(next.id)} className="h-11 w-full">{`Next room: ${next.roomNumber}`}</Button>
        ) : (
          <Button variant="outline" onClick={() => onOpen(null)} className="h-11 w-full">
            Back to my rooms
          </Button>
        )}
        {found}
      </div>
    )
  }

  return (
    <div data-slot="room-task" data-step={task.status === 'pending' ? 'start' : 'clean'} className="space-y-4">
      <div className="space-y-3 rounded-lg border border-border bg-surface p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-xl font-semibold text-foreground">{`Room ${task.roomNumber}`}</h1>
            <p className="text-base text-muted-foreground">{`${TASK_TYPE[task.type]} · ${task.roomTypeName} · floor ${task.floor}`}</p>
          </div>
          <StatusChip tone={TASK_STATUS[task.status].tone} label={TASK_STATUS[task.status].label} />
        </div>
        {task.priority ? <StatusChip tone="warn" label="A guest arrives to this room today" /> : null}
        {task.status === 'pending' ? (
          <Button onClick={() => start.mutate()} disabled={start.isPending} className="h-11 w-full">
            <Play aria-hidden />
            Start cleaning
          </Button>
        ) : (
          <>
            {task.startedAt ? <p className="text-sm text-muted-foreground">{`Started at ${formatTime(task.startedAt)}`}</p> : null}
            <div className="grid gap-1">
              <Label htmlFor="my-room-issue">Anything the clean found (optional)</Label>
              <Textarea id="my-room-issue" value={issue} onChange={(event) => setIssue(event.target.value)} maxLength={500} placeholder="A lamp that does not work, a stain on the carpet" />
            </div>
            <Button onClick={() => complete.mutate()} disabled={complete.isPending} className="h-11 w-full">
              <SprayCan aria-hidden />
              Complete room
            </Button>
          </>
        )}
      </div>
      {/* Only while the room is to clean: until then no next guest can be in it. */}
      <MinibarButton room={place} />
      {canReport ? (
        <>
          <Button variant="outline" onClick={() => setReporting(true)} className="h-11 w-full">
            <TriangleAlert aria-hidden />
            Report an issue
          </Button>
          {/* What was reported is also noted on the clean, as in the original, unless something is written there already. */}
          <ReportIssue room={{ id: task.roomId, number: task.roomNumber }} open={reporting} cleaning onOpenChange={setReporting} onReported={(title) => setIssue((written) => written || title)} />
        </>
      ) : null}
      {found}
    </div>
  )
}
