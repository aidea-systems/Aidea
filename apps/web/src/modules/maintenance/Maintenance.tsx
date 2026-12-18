import { zodResolver } from '@hookform/resolvers/zod'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Wrench } from 'lucide-react'
import { useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { toast } from 'sonner'
import { z } from 'zod'

import type { MaintenanceConfig } from '@/core/packs'
import { demoNow, formatAge, formatDate, formatDateTime } from '@/core/format'
import { DataTable, KpiCard, PageHeader, StatusChip, type DataTableColumn } from '@/design/patterns'
import { Button } from '@/design/ui/button'
import { Input } from '@/design/ui/input'
import { Textarea } from '@/design/ui/textarea'
import { FAULT_DUE_HINT, listFaults, listMaintenanceRooms, reportFault, type TaskView } from '@/data/repositories'

import { Field, FormDialog, NO_VALUE, SelectField, TASK_PRIORITY, TASK_STATUS, TaskDrawer, define, isTaskToDo, loadError, statusOf, useRecordParam, useUnit, type TaskPlace } from '../shared'

const SOURCE = 'Faults reported here'
/** How often the list is read again, so that a fault someone reported is on the screen without a reload. */
const REFRESH_MS = 10_000
const WORDS = { noun: 'Work order', start: 'Start work' }

type FaultsQuery = { data?: TaskView[]; isPending: boolean; isError: boolean; refetch: () => unknown }

/**
 * Maintenance (spec 8.3), on the faults of the server: work orders, and
 * "report a fault".
 *
 * A work order here is a fault, and a fault is a task for the maintenance
 * department (apps/api, ADR 0028, "Faults"): whoever repairs it finds it on
 * their own Tasks, and starting it makes it theirs. So of the original's
 * work order this has no number, no "waiting for parts", no piece of
 * equipment and no cost, and the original's second tab, the equipment
 * register with its code labels and service dates, is left out with its two
 * cards: nothing records equipment yet. Every work order is a fault; there is
 * no preventive work.
 *
 * Not in the original: a work order can be given to someone and cancelled
 * with a reason (the shared drawer), and it opens its room.
 *
 * The room link and its word come from the pack.
 */
export function Maintenance({ config }: { config: MaintenanceConfig }) {
  const { unitId, unitName, labelOf, may } = useUnit()
  const [recordId, setRecord] = useRecordParam()
  const [reporting, setReporting] = useState(false)
  const orders = useQuery({ queryKey: ['unit', unitId, 'faults'], queryFn: () => listFaults(unitId), refetchInterval: REFRESH_MS })
  // A pack that ties faults to rooms has its rooms on a screen of that name.
  const place: TaskPlace | undefined = config.roomLink ? { label: config.roomLink.label, path: 'rooms' } : undefined

  const rows = orders.data ?? []
  const now = demoNow()
  const open = rows.filter(isTaskToDo)
  const overdue = open.filter((order) => order.overdue)
  const canReport = may('create', 'maintenance')

  return (
    <div data-slot="maintenance" className="space-y-6">
      <PageHeader
        title={labelOf('maintenance', 'Maintenance')}
        context={unitName}
        primaryAction={
          canReport ? (
            <Button onClick={() => setReporting(true)} className="max-md:h-11">
              <Wrench aria-hidden />
              Report a fault
            </Button>
          ) : undefined
        }
      />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard label="Open work orders" value={orders.data ? String(open.length) : undefined} status={statusOf(orders)} error={loadError('The work orders', orders)} definition={define('Work orders that are open or in progress.', SOURCE, now, 'Faults only: there is no preventive work yet.')} />
        <KpiCard
          label="Overdue"
          value={orders.data ? String(overdue.length) : undefined}
          status={statusOf(orders)}
          error={loadError('The work orders', orders)}
          definition={define('Open work orders whose due time has passed. A fault is due 4 hours after it is reported when urgent, 24 hours when high, 3 days when normal and 7 days when low.', SOURCE, now, 'Open work orders.')}
          footer={overdue[0] ? <p className="truncate text-sm text-muted-foreground">Oldest: {overdue[0].title}</p> : undefined}
        />
      </div>

      <WorkOrders place={place} orders={orders} onOpen={setRecord} selected={recordId} />

      <TaskDrawer key={recordId ?? 'none'} task={rows.find((order) => order.id === recordId)} open={recordId !== null} loading={orders.isPending} place={place} module="maintenance" words={WORDS} onClose={() => setRecord(null)} />
      {canReport ? <ReportFault open={reporting} roomLabel={config.roomLink?.label} onOpenChange={setReporting} /> : null}
    </div>
  )
}

function WorkOrders({ place, orders, onOpen, selected }: { place: TaskPlace | undefined; orders: FaultsQuery; onOpen: (id: string) => void; selected: string | null }) {
  const now = demoNow()
  const columns: DataTableColumn<TaskView>[] = [
    {
      id: 'order',
      header: 'Work order',
      sortValue: (order) => order.title,
      cell: (order) => (
        <span className="block min-w-0">
          <span className="block truncate font-medium text-foreground">{order.title}</span>
          <span className="block truncate text-sm text-muted-foreground">{order.detail ? `Fault · ${order.detail}` : 'Fault'}</span>
        </span>
      ),
    },
    ...(place
      ? [
          {
            id: 'place',
            header: place.label,
            hideOnPhone: true,
            sortValue: (order: TaskView) => order.room?.number,
            cell: (order: TaskView) => <span className="text-muted-foreground">{order.room ? `${place.label} ${order.room.number}` : NO_VALUE}</span>,
          },
        ]
      : []),
    { id: 'priority', header: 'Priority', hideOnPhone: true, sortValue: (order) => TASK_PRIORITY[order.priority].rank, cell: (order) => TASK_PRIORITY[order.priority].label },
    { id: 'assignee', header: 'Assigned to', hideOnPhone: true, sortValue: (order) => order.assigneeName, cell: (order) => order.assigneeName ?? <span className="text-muted-foreground">Nobody yet</span> },
    {
      id: 'due',
      header: 'Due',
      sortValue: (order) => order.dueAt,
      cell: (order) => (!isTaskToDo(order) ? <span className="text-muted-foreground">{formatDate(order.dueAt)}</span> : order.overdue ? <StatusChip tone="bad" label={`Overdue, ${formatAge(order.dueAt, now)}`} /> : formatDate(order.dueAt)),
    },
    { id: 'status', header: 'Status', sortValue: (order) => order.status, cell: (order) => <StatusChip tone={TASK_STATUS[order.status].tone} label={TASK_STATUS[order.status].label} /> },
  ]
  return (
    <DataTable
      label="Work orders"
      rows={orders.data ?? []}
      columns={columns}
      getRowId={(order) => order.id}
      searchText={(order) => `${order.title} ${order.detail ?? ''} ${order.room?.number ?? ''} ${order.assigneeName ?? ''}`}
      searchPlaceholder="Search work orders"
      filters={[
        {
          id: 'status',
          label: 'Status',
          options: [{ value: 'overdue', label: 'Overdue' }, ...Object.entries(TASK_STATUS).map(([value, entry]) => ({ value, label: entry.label }))],
          matches: (order, value) => (value === 'overdue' ? order.overdue : order.status === value),
        },
        { id: 'priority', label: 'Priority', options: Object.entries(TASK_PRIORITY).map(([value, entry]) => ({ value, label: entry.label })), matches: (order, value) => order.priority === value },
      ]}
      onRowClick={(order) => onOpen(order.id)}
      selectedRowId={selected ?? undefined}
      status={statusOf(orders)}
      error={loadError('The work orders', orders)}
      empty={{ title: 'No work orders', description: 'A work order is opened when a fault is reported.' }}
    />
  )
}

const NO_ROOM = 'none'
const faultSchema = z.object({
  title: z.string().trim().min(3, 'Say in a few words what is wrong.').max(80, 'Keep it under 80 characters.'),
  roomId: z.string(),
  priority: z.enum(['low', 'normal', 'high', 'urgent']),
  description: z.string().trim().max(200, 'Keep the details under 200 characters.'),
})
type FaultValues = z.infer<typeof faultSchema>

function ReportFault({ open, roomLabel, onOpenChange }: { open: boolean; roomLabel?: string; onOpenChange: (open: boolean) => void }) {
  const { unitId } = useUnit()
  const queryClient = useQueryClient()
  // Rooms are offered only where the pack ties faults to rooms.
  const rooms = useQuery({ queryKey: ['unit', unitId, 'maintenance-rooms'], queryFn: () => listMaintenanceRooms(unitId), enabled: roomLabel !== undefined, staleTime: 5 * 60_000 })
  const form = useForm<FaultValues>({ resolver: zodResolver(faultSchema), defaultValues: { title: '', roomId: NO_ROOM, priority: 'normal', description: '' } })
  const errors = form.formState.errors
  const room = useWatch({ control: form.control, name: 'roomId' })
  const priority = useWatch({ control: form.control, name: 'priority' })
  // One id for as long as the form stays open: sent twice, it makes one work order.
  const [requestId, setRequestId] = useState(() => crypto.randomUUID())
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Report a fault"
      description="A work order is opened, and maintenance has it on its list at once."
      submitLabel="Report fault"
      form={form}
      onSubmit={async (values) => {
        const order = await reportFault({
          unitId,
          clientRequestId: requestId,
          title: values.title,
          detail: values.description,
          priority: values.priority,
          ...(values.roomId === NO_ROOM ? {} : { roomId: values.roomId }),
        })
        setRequestId(crypto.randomUUID())
        form.reset()
        await queryClient.invalidateQueries({ queryKey: ['unit', unitId] })
        toast.success(`${order.title}: reported, due ${formatDateTime(order.dueAt)}`)
      }}
    >
      <Field label="What is wrong?" error={errors.title?.message}>
        {(control) => <Input {...control} autoComplete="off" className="max-md:h-11" {...form.register('title')} />}
      </Field>
      {roomLabel && rooms.data ? (
        // Only once the rooms are here: a list opened while it loads would stay empty.
        <SelectField
          label={roomLabel}
          value={room}
          onChange={(value) => form.setValue('roomId', value)}
          options={[{ value: NO_ROOM, label: `Not in a ${roomLabel.toLowerCase()}` }, ...rooms.data.map((entry) => ({ value: entry.id, label: `${roomLabel} ${entry.number} · floor ${entry.floor}` }))]}
        />
      ) : null}
      <SelectField label="Priority" value={priority} onChange={(value) => form.setValue('priority', value as FaultValues['priority'])} options={Object.entries(TASK_PRIORITY).map(([value, entry]) => ({ value, label: entry.label }))} hint={FAULT_DUE_HINT} />
      <Field label="Details" error={errors.description?.message}>
        {(control) => <Textarea {...control} rows={3} {...form.register('description')} />}
      </Field>
    </FormDialog>
  )
}
