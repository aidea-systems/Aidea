import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { toast } from 'sonner'
import { z } from 'zod'

import { useAccess } from '@/core/access'
import { isUnitNode, useOrg } from '@/core/context'
import { demoNow, formatNumber } from '@/core/format'
import { DataTable, KpiCard, PageHeader, RecordDrawer, StatusChip, SummaryFacts, type DataTableColumn } from '@/design/patterns'
import { Button } from '@/design/ui/button'
import { Checkbox } from '@/design/ui/checkbox'
import { Input } from '@/design/ui/input'
import { Label } from '@/design/ui/label'
import { Switch } from '@/design/ui/switch'
import {
  STAFF_PERMISSIONS,
  STAFF_PERMISSION_LABELS,
  addEmployee,
  getStaffRecord,
  listEmployees,
  listUsers,
  setEmployeeActive,
  setEmployeePin,
  updateEmployee,
  type EmployeeView,
  type StaffPermission,
} from '@/data/repositories'

import { Field, FormDialog, NO_VALUE, actionMessage, define, loadError, statusOf, useRecordParam, useUnit } from '../shared'

const SOURCE = 'Staff records'

/**
 * The employee directory (spec 8.3), on the staff records of the server.
 *
 * Trimmed to what the server records (apps/web/README.md): no department, job
 * title, employment, hours, next shift, start date, contact details or labour
 * cost, so one figure of the original's four and no filters by department or
 * employment. Added: whether an OIB is on record, a second figure for the
 * people without one (they cannot issue a receipt), where else each person
 * works, and their staff permissions.
 *
 * Not in the original, and the owner's only (ADR 0026, decision 6): adding
 * someone, changing their record, setting a PIN, the two permissions, and
 * taking someone off staff or back. The venue's managers read the list and
 * change nothing. Whether the reader is the owner is asked the way the
 * company page asks it: who may open Users and roles.
 */
export function Employees() {
  const { unitId, unitName, labelOf } = useUnit()
  const access = useAccess()
  const org = useOrg()
  const queryClient = useQueryClient()
  const owner = access.canOpenAdmin('users')
  const [recordId, setRecord] = useRecordParam()
  const [adding, setAdding] = useState(false)
  const employees = useQuery({ queryKey: ['unit', unitId, 'employees'], queryFn: () => listEmployees(unitId, true) })
  // Which sign-in is which person: the owner's to know, from Users and roles.
  const users = useQuery({ queryKey: ['users'], queryFn: listUsers, enabled: owner })
  const rows = [...(employees.data ?? [])].sort((a, b) => Number(b.isActive) - Number(a.isActive) || a.name.localeCompare(b.name))
  const active = rows.filter((employee) => employee.isActive)
  const open = rows.find((employee) => employee.id === recordId)
  const now = demoNow()
  const venueName = (id: string) => org.byId.get(id)?.name ?? 'A venue not shown'
  const signsInAs = (id: string) => users.data?.users.find((user) => user.staffMember?.id === id)?.name
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['unit', unitId, 'employees'] })

  const columns: DataTableColumn<EmployeeView>[] = [
    {
      id: 'employee',
      header: 'Employee',
      sortValue: (employee) => employee.name,
      cell: (employee) => (
        <span className="block min-w-0">
          <span className={`block truncate font-medium ${employee.isActive ? 'text-foreground' : 'text-muted-foreground line-through'}`}>{employee.name}</span>
          <span className="block truncate text-sm text-muted-foreground">{employee.hasOib ? 'OIB on record' : 'No OIB: cannot issue a receipt'}</span>
        </span>
      ),
    },
    { id: 'venues', header: 'Works at', hideOnPhone: true, sortValue: (employee) => employee.unitIds.length, cell: (employee) => <span className="text-muted-foreground">{employee.unitIds.map(venueName).join(', ') || NO_VALUE}</span> },
    {
      id: 'permissions',
      header: 'Staff permissions',
      hideOnPhone: true,
      sortValue: (employee) => employee.permissions.length,
      cell: (employee) =>
        employee.permissions.length === 0 ? (
          <span className="text-muted-foreground">None</span>
        ) : (
          <span className="flex flex-wrap gap-1">
            {employee.permissions.map((permission) => (
              <StatusChip key={permission} label={STAFF_PERMISSION_LABELS[permission]} size="sm" />
            ))}
          </span>
        ),
    },
    { id: 'status', header: 'Status', sortValue: (employee) => Number(employee.isActive), cell: (employee) => (employee.isActive ? <StatusChip label="Active" tone="good" size="sm" /> : <StatusChip label="Deactivated" size="sm" />) },
  ]

  return (
    <div data-slot="employees" className="space-y-6">
      <PageHeader
        title={labelOf('team', 'Employees')}
        context={unitName}
        primaryAction={
          owner ? (
            <Button onClick={() => setAdding(true)}>
              <Plus aria-hidden />
              Add employee
            </Button>
          ) : undefined
        }
      />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard
          label="Employees"
          value={employees.data ? formatNumber(active.length) : undefined}
          status={statusOf(employees)}
          error={loadError('The employees', employees)}
          definition={define('Everyone on staff who works at this venue and is not deactivated. One person can work at several venues.', SOURCE, now, 'People who were taken off staff are listed below the others and not counted.')}
        />
        <KpiCard
          label="Without an OIB"
          value={employees.data ? formatNumber(active.filter((employee) => !employee.hasOib).length) : undefined}
          status={statusOf(employees)}
          error={loadError('The employees', employees)}
          definition={define('People on staff here with no OIB on record. Every receipt carries the OIB of whoever issues it, so they can serve tables and count a drawer but not take a payment.', SOURCE, now, 'Active staff only.')}
        />
      </div>

      <DataTable
        label="Employees"
        rows={rows}
        columns={columns}
        getRowId={(employee) => employee.id}
        searchText={(employee) => employee.name}
        searchPlaceholder="Search employees"
        filters={[
          {
            id: 'status',
            label: 'Status',
            options: [
              { value: 'active', label: 'Active' },
              { value: 'deactivated', label: 'Deactivated' },
            ],
            matches: (employee, value) => (value === 'active') === employee.isActive,
          },
        ]}
        pageSize={12}
        onRowClick={(employee) => setRecord(employee.id)}
        selectedRowId={recordId ?? undefined}
        status={statusOf(employees)}
        error={loadError('The employees', employees)}
        empty={{ title: 'No employees yet', description: owner ? 'Add the people who work here: they log in at a till or a desk with their name and a PIN.' : 'People appear here once the owner adds them to this venue.' }}
      />

      <RecordDrawer
        open={recordId !== null}
        onOpenChange={(next) => (next ? undefined : setRecord(null))}
        title={open?.name ?? 'Employee'}
        subtitle={open ? (open.isActive ? 'Active' : 'Deactivated') : undefined}
        status={employees.isPending ? 'loading' : open ? 'ready' : 'empty'}
        empty={{ title: 'Employee not found', description: 'This person does not work at this venue.' }}
        summary={
          open ? (
            <div className="space-y-4">
              <SummaryFacts
                facts={[
                  { label: 'Works at', value: open.unitIds.map(venueName).join(', ') || NO_VALUE },
                  { label: 'OIB', value: owner ? <OwnersOib id={open.id} /> : open.hasOib ? 'On record' : 'None: cannot issue a receipt' },
                  ...(owner ? [{ label: 'Signs in as', value: signsInAs(open.id) ?? 'No sign-in' }] : []),
                ]}
              />
              <Permissions employee={open} editable={owner && open.isActive} onChanged={refresh} />
            </div>
          ) : undefined
        }
        actions={owner && open ? <OwnerActions key={open.id} employee={open} onChanged={refresh} /> : undefined}
      />

      {owner ? (
        <AddEmployee
          open={adding}
          onOpenChange={setAdding}
          unitId={unitId}
          onDone={async (id) => {
            await refresh()
            setRecord(id)
          }}
        />
      ) : null}
    </div>
  )
}

/** The OIB itself, read for the owner only when a record is open. */
function OwnersOib({ id }: { id: string }) {
  const record = useQuery({ queryKey: ['staff-record', id], queryFn: () => getStaffRecord(id), gcTime: 0 })
  if (record.isPending) return <span className="text-muted-foreground">Loading</span>
  if (record.isError) return <span className="text-muted-foreground">Not loaded</span>
  return <>{record.data.oib ?? 'None: cannot issue a receipt'}</>
}

/** The two staff permissions: switches for the owner, a list for everyone else. */
function Permissions({ employee, editable, onChanged }: { employee: EmployeeView; editable: boolean; onChanged: () => Promise<unknown> }) {
  const change = useMutation({
    mutationFn: (permissions: StaffPermission[]) => updateEmployee(employee.id, { permissions }),
    onSuccess: async () => {
      await onChanged()
    },
    onError: (error) => toast.error(actionMessage(error)),
  })
  return (
    <section aria-label="Staff permissions" className="space-y-2">
      <h3 className="text-sm font-medium text-foreground">Staff permissions</h3>
      <p className="text-sm text-muted-foreground">Selling, payments, tables, shifts and cash in or out are open to everyone logged in. These two are not.</p>
      <ul className="space-y-1">
        {STAFF_PERMISSIONS.map((permission) => {
          const held = employee.permissions.includes(permission)
          return (
            <li key={permission} className="flex items-center justify-between gap-3">
              <Label htmlFor={`permission-${permission}`} className="font-normal">
                {STAFF_PERMISSION_LABELS[permission]}
              </Label>
              <Switch
                id={`permission-${permission}`}
                checked={held}
                disabled={!editable || change.isPending}
                onCheckedChange={(checked) => change.mutate(checked ? [...employee.permissions, permission] : employee.permissions.filter((entry) => entry !== permission))}
              />
            </li>
          )
        })}
      </ul>
    </section>
  )
}

/** What the owner can do with a record. Not in the original. */
function OwnerActions({ employee, onChanged }: { employee: EmployeeView; onChanged: () => Promise<unknown> }) {
  const [editing, setEditing] = useState(false)
  const [pin, setPin] = useState(false)
  const lifecycle = useMutation({
    mutationFn: () => setEmployeeActive(employee.id, !employee.isActive),
    onSuccess: async (saved) => {
      await onChanged()
      toast.success(saved.isActive ? `${saved.name} is back on staff` : `${saved.name} was taken off staff. Their record stays.`)
    },
    onError: (error) => toast.error(actionMessage(error)),
  })
  return (
    <div className="flex flex-wrap gap-2">
      {employee.isActive ? (
        <>
          <Button variant="outline" onClick={() => setEditing(true)} className="max-md:h-11">
            Edit
          </Button>
          <Button variant="outline" onClick={() => setPin(true)} className="max-md:h-11">
            Set PIN
          </Button>
        </>
      ) : null}
      <Button variant="ghost" onClick={() => lifecycle.mutate()} disabled={lifecycle.isPending} className="max-md:h-11">
        {employee.isActive ? 'Deactivate' : 'Reactivate'}
      </Button>
      <EditEmployee employee={employee} open={editing} onOpenChange={setEditing} onDone={onChanged} />
      <SetPin employee={employee} open={pin} onOpenChange={setPin} />
    </div>
  )
}

const OIB_HINT = 'Optional. Without it this person cannot issue a receipt: the law puts the OIB of whoever issues one on it.'
const pinSchema = z.string().regex(/^\d{4,8}$/, 'A PIN is 4 to 8 digits.')
const recordSchema = z.object({
  name: z.string().trim().min(1, 'Give a name.').max(120, 'Keep it under 120 characters.'),
  oib: z
    .string()
    .trim()
    .refine((value) => value === '' || /^\d{11}$/.test(value.replace(/\s/g, '')), 'An OIB is eleven digits.'),
  unitIds: z.array(z.string()).min(1, 'Choose at least one venue.'),
})
const addSchema = recordSchema.extend({ pin: pinSchema, permissions: z.array(z.enum(['cancel-receipts', 'take-back-cash'])) })

/** The venues of the organization, outlets included, as choices. */
function useVenueChoices(): { id: string; name: string }[] {
  const org = useOrg()
  return org.nodes.filter(isUnitNode).map((node) => ({ id: node.id, name: node.name }))
}

function VenueChoices({ value, onChange, error }: { value: string[]; onChange: (next: string[]) => void; error?: string }) {
  const venues = useVenueChoices()
  return (
    <fieldset className="grid gap-1.5">
      <legend className="text-sm font-medium text-foreground">Works at</legend>
      {venues.map((venue) => (
        <Label key={venue.id} className="flex items-center gap-2 font-normal">
          <Checkbox checked={value.includes(venue.id)} onCheckedChange={(checked) => onChange(checked === true ? [...value, venue.id] : value.filter((id) => id !== venue.id))} />
          {venue.name}
        </Label>
      ))}
      <p className="text-sm text-muted-foreground">One person can work at several venues, with one PIN.</p>
      {error ? (
        <p role="alert" className="text-sm text-bad">
          {error}
        </p>
      ) : null}
    </fieldset>
  )
}

/** Someone new on staff, at this venue unless chosen otherwise. Not in the original. */
function AddEmployee({ open, onOpenChange, unitId, onDone }: { open: boolean; onOpenChange: (open: boolean) => void; unitId: string; onDone: (id: string) => Promise<void> }) {
  const form = useForm<z.infer<typeof addSchema>>({ resolver: zodResolver(addSchema), values: { name: '', oib: '', pin: '', unitIds: [unitId], permissions: [] } })
  const unitIds = useWatch({ control: form.control, name: 'unitIds' })
  const permissions = useWatch({ control: form.control, name: 'permissions' })
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Add an employee"
      description="They log in at a till or a desk with their name and this PIN. Tell them the PIN; it is not shown again."
      submitLabel="Add employee"
      form={form}
      onSubmit={async (values) => {
        const saved = await addEmployee({ name: values.name, oib: values.oib === '' ? null : values.oib, pin: values.pin, unitIds: values.unitIds, permissions: values.permissions })
        await onDone(saved.id)
        toast.success(`${saved.name} is on staff`)
      }}
    >
      <Field label="Name" error={form.formState.errors.name?.message} hint="As the till shows it to tap: a first name, with a surname where two share one.">
        {(control) => <Input {...control} autoComplete="off" {...form.register('name')} />}
      </Field>
      <Field label="OIB" error={form.formState.errors.oib?.message} hint={OIB_HINT}>
        {(control) => <Input {...control} inputMode="numeric" autoComplete="off" {...form.register('oib')} />}
      </Field>
      <Field label="PIN" error={form.formState.errors.pin?.message} hint="4 to 8 digits.">
        {(control) => <Input {...control} type="password" inputMode="numeric" autoComplete="new-password" maxLength={8} {...form.register('pin')} />}
      </Field>
      <VenueChoices value={unitIds} onChange={(next) => form.setValue('unitIds', next, { shouldValidate: form.formState.isSubmitted })} error={form.formState.errors.unitIds?.message} />
      <fieldset className="grid gap-1.5">
        <legend className="text-sm font-medium text-foreground">Staff permissions</legend>
        {STAFF_PERMISSIONS.map((permission) => (
          <Label key={permission} className="flex items-center gap-2 font-normal">
            <Checkbox
              checked={permissions.includes(permission)}
              onCheckedChange={(checked) => form.setValue('permissions', checked === true ? [...permissions, permission] : permissions.filter((entry) => entry !== permission))}
            />
            {STAFF_PERMISSION_LABELS[permission]}
          </Label>
        ))}
        <p className="text-sm text-muted-foreground">None unless chosen. They can be given later.</p>
      </fieldset>
    </FormDialog>
  )
}

/** Change a record: name, OIB, venues. Not in the original. */
function EditEmployee({ employee, open, onOpenChange, onDone }: { employee: EmployeeView; open: boolean; onOpenChange: (open: boolean) => void; onDone: () => Promise<unknown> }) {
  const record = useQuery({ queryKey: ['staff-record', employee.id], queryFn: () => getStaffRecord(employee.id), enabled: open, gcTime: 0 })
  const form = useForm<z.infer<typeof recordSchema>>({
    resolver: zodResolver(recordSchema),
    values: { name: record.data?.name ?? employee.name, oib: record.data?.oib ?? '', unitIds: record.data?.unitIds ?? employee.unitIds },
  })
  const unitIds = useWatch({ control: form.control, name: 'unitIds' })
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Edit ${employee.name}`}
      description="Taking someone off a venue ends nothing they did there; they can no longer log in at it."
      submitLabel="Save"
      form={form}
      onSubmit={async (values) => {
        const saved = await updateEmployee(employee.id, { name: values.name, oib: values.oib === '' ? null : values.oib, unitIds: values.unitIds })
        await onDone()
        toast.success(`Saved ${saved.name}`)
      }}
    >
      <Field label="Name" error={form.formState.errors.name?.message}>
        {(control) => <Input {...control} autoComplete="off" {...form.register('name')} />}
      </Field>
      <Field label="OIB" error={form.formState.errors.oib?.message} hint={record.isPending ? 'Loading the record.' : OIB_HINT}>
        {(control) => <Input {...control} inputMode="numeric" autoComplete="off" disabled={record.isPending} {...form.register('oib')} />}
      </Field>
      <VenueChoices value={unitIds} onChange={(next) => form.setValue('unitIds', next, { shouldValidate: form.formState.isSubmitted })} error={form.formState.errors.unitIds?.message} />
    </FormDialog>
  )
}

/** A new PIN, typed by the owner. Not in the original. */
function SetPin({ employee, open, onOpenChange }: { employee: EmployeeView; open: boolean; onOpenChange: (open: boolean) => void }) {
  const form = useForm<{ pin: string }>({ resolver: zodResolver(z.object({ pin: pinSchema })), values: { pin: '' } })
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={`New PIN for ${employee.name}`}
      description="Whoever is logged in as this person at a till or a desk is logged out. Tell them the new PIN; it is not shown again."
      submitLabel="Set PIN"
      form={form}
      onSubmit={async (values) => {
        await setEmployeePin(employee.id, values.pin)
        form.reset({ pin: '' })
        toast.success(`${employee.name} has a new PIN`)
      }}
    >
      <Field label="PIN" error={form.formState.errors.pin?.message} hint="4 to 8 digits.">
        {(control) => <Input {...control} type="password" inputMode="numeric" autoComplete="new-password" maxLength={8} {...form.register('pin')} />}
      </Field>
    </FormDialog>
  )
}
