import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, FileText, Plus, Split } from 'lucide-react'
import { useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { Link, useParams } from 'react-router'
import { toast } from 'sonner'
import { z } from 'zod'

import { formatDate, formatDayMonth, formatMoney } from '@/core/format'
import { DataTable, KpiCard, PageHeader, StatusChip, type DataTableColumn } from '@/design/patterns'
import { Button } from '@/design/ui/button'
import { Checkbox } from '@/design/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/design/ui/dialog'
import { Input } from '@/design/ui/input'
import { Textarea } from '@/design/ui/textarea'
import { addBillCharge, getGuestBill, moveBillLines, removeBillCharge, type BillNumber, type GuestBillView } from '@/data/repositories'
import { BarList, Field, FormDialog, Panel, SelectField, actionMessage, countOf, decimalNumber, define, loadError, statusOf, toNumber, useUnit } from '@/modules/shared'

import { NOT_FISCAL, NOT_FISCAL_EN, RESERVATION_STATUS, guestsOf } from '../lib/labels'

const SOURCE = 'Guest bill: room nights and tourist tax worked out from the stay, extras entered here'
type Line = GuestBillView['lines'][number]

/**
 * Guest bill (spec 8.4): charges by date and department, add a charge, split
 * the bill and preview it.
 *
 * The original also records payments, shows what was paid and the balance,
 * and reads "net of VAT". Here nothing is paid on this screen: a payment is a
 * fiscal receipt in this system, and that is the next step (ADR 0025). So
 * there is no Payments panel and no Paid or Balance figure, and every amount
 * has its VAT in it and says so. They return with paying.
 *
 * One thing here is not in the original: a charge added by hand can be taken
 * off again, with a reason. The original has no way to correct a wrong
 * charge; here a line is never changed or deleted, so a second line cancels
 * it and both stay on the bill.
 */
export function GuestBill() {
  const { reservationId = '' } = useParams()
  const { unitId, unitName, linkTo, may } = useUnit()
  const [dialog, setDialog] = useState<'charge' | 'split' | 'preview' | null>(null)
  const [removing, setRemoving] = useState<Line | null>(null)
  const query = useQuery({ queryKey: ['unit', unitId, 'guest-bill', reservationId], queryFn: () => getGuestBill(unitId, reservationId), retry: false })
  const bill = query.data
  const reservation = bill?.reservation
  const canEdit = may('edit', 'reservations')
  const inHouse = reservation?.status === 'in-house'
  const correctable = reservation?.status === 'in-house' || reservation?.status === 'checked-out'
  const closed = reservation?.status === 'cancelled' || reservation?.status === 'no-show'
  const split = (bill?.bills.length ?? 0) > 1
  const back = linkTo('reservations', reservation ? { record: reservation.id } : undefined)
  const kpi = { status: statusOf(query), error: { title: 'The bill could not be shown', message: query.error instanceof Error ? actionMessage(query.error) : 'The reservation may belong to another property.', onRetry: () => void query.refetch() } }
  const canCharge = canEdit && inHouse && (bill?.chargeableDepartments.length ?? 0) > 0

  const columns: DataTableColumn<Line>[] = [
    { id: 'date', header: 'Date', sortValue: (line) => line.date, cell: (line) => formatDate(line.date) },
    { id: 'department', header: 'Department', sortValue: (line) => line.department, cell: (line) => line.department },
    {
      id: 'description',
      header: 'Description',
      hideOnPhone: true,
      sortValue: (line) => line.description,
      cell: (line) => <span className={line.struck && line.amount > 0 ? 'text-muted-foreground line-through' : 'text-muted-foreground'}>{line.description}</span>,
    },
    ...(split ? [{ id: 'bill', header: 'Bill', hideOnPhone: true, sortValue: (line: Line) => line.bill, cell: (line: Line) => (line.bill === 2 ? 'Bill B' : 'Bill A') }] : []),
    { id: 'amount', header: 'Amount', align: 'right', sortValue: (line) => line.amount, cell: (line) => formatMoney(line.amount) },
  ]

  return (
    <div data-slot="guest-bill" className="space-y-6">
      {back ? (
        <Link to={back} className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline max-md:min-h-11">
          <ArrowLeft aria-hidden className="size-4" />
          Back to the reservation
        </Link>
      ) : null}
      <PageHeader
        title={reservation ? `Guest bill: ${reservation.guestName}` : 'Guest bill'}
        context={reservation ? `${unitName} · ${reservation.code} · room ${reservation.roomNumber} · ${formatDayMonth(reservation.arrival)} to ${formatDate(reservation.departure)}` : unitName}
        meta={reservation ? <StatusChip tone={RESERVATION_STATUS[reservation.status].tone} label={RESERVATION_STATUS[reservation.status].label} /> : undefined}
        primaryAction={
          canCharge ? (
            <Button onClick={() => setDialog('charge')} className="max-md:h-11">
              <Plus aria-hidden />
              Add charge
            </Button>
          ) : undefined
        }
        menu={
          bill
            ? [
                ...(canEdit && !closed && bill.lines.length > 0 ? [{ label: 'Split bill', icon: Split, onSelect: () => setDialog('split') }] : []),
                { label: 'Bill preview', icon: FileText, onSelect: () => setDialog('preview') },
              ]
            : undefined
        }
      />

      <div className="grid gap-4 sm:grid-cols-3">
        <KpiCard
          label="Charges"
          value={bill ? formatMoney(bill.charges) : undefined}
          {...kpi}
          definition={define('Everything on the bill of this stay: room nights, tourist tax and extras.', SOURCE, undefined, 'With VAT. Tourist tax is on the bill but is not revenue of the hotel. Nothing has been invoiced or paid here.')}
          footer={
            bill && reservation ? (
              <p className="text-sm text-muted-foreground">{`${countOf(bill.nights, 'night')} charged · ${guestsOf(reservation)}${bill.touristTax > 0 ? ` · ${formatMoney(bill.touristTax)} tourist tax` : ''}`}</p>
            ) : undefined
          }
        />
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <Panel title="Charges" description="By date and department, with VAT" flush className="xl:col-span-2">
          <DataTable
            label="Charges on the bill"
            rows={bill?.lines ?? []}
            columns={columns}
            getRowId={(line) => line.id}
            filters={[{ id: 'department', label: 'Department', options: (bill?.byDepartment ?? []).map((row) => ({ value: row.department, label: row.department })), matches: (line, value) => line.department === value }]}
            pageSize={10}
            initialSort={{ columnId: 'date', direction: 'desc' }}
            onRowClick={canEdit && correctable ? (line) => (line.chargeId ? setRemoving(line) : undefined) : undefined}
            status={statusOf(query)}
            error={loadError('The charges', query)}
            empty={{ title: 'No charges yet', description: 'A room night and its tourist tax appear with each night of the stay, from check-in. Extras are added here.' }}
            className="rounded-none border-0"
          />
        </Panel>

        <div className="min-w-0 space-y-4">
          {split && bill ? (
            <Panel title="Split bill" description="Each bill with its own total">
              <ul className="divide-y divide-border">
                {bill.bills.map((entry) => (
                  <li key={entry.bill} className="flex items-center justify-between gap-3 py-2">
                    <span className="min-w-0">
                      <span className="block text-base font-medium text-foreground">{entry.label}</span>
                      {entry.touristTax > 0 ? <span className="block text-sm text-muted-foreground">{`${formatMoney(entry.touristTax)} of it tourist tax`}</span> : null}
                    </span>
                    <span className="shrink-0 text-base text-foreground">{formatMoney(entry.charges)}</span>
                  </li>
                ))}
              </ul>
            </Panel>
          ) : null}
          <Panel title="By department" status={statusOf(query) ?? (bill?.byDepartment.length === 0 ? 'empty' : undefined)} empty={{ title: 'No charges yet' }} error={loadError('The departments', query)}>
            <BarList label="Charges by department" rows={(bill?.byDepartment ?? []).map((row) => ({ id: row.department, label: row.department, value: row.amount }))} format={(value) => formatMoney(value)} />
          </Panel>
        </div>
      </div>

      {bill && canCharge ? <AddCharge key={`charge:${bill.lines.length}`} bill={bill} open={dialog === 'charge'} onOpenChange={(next) => setDialog(next ? 'charge' : null)} /> : null}
      {bill && canEdit && dialog === 'split' ? <SplitBill bill={bill} onClose={() => setDialog(null)} /> : null}
      {bill && dialog === 'preview' ? <BillPreview bill={bill} onClose={() => setDialog(null)} /> : null}
      {bill && removing ? <RemoveCharge key={removing.id} bill={bill} line={removing} onClose={() => setRemoving(null)} /> : null}
    </div>
  )
}

const billOptions = (bill: GuestBillView) => bill.bills.map((entry) => ({ value: String(entry.bill), label: `${entry.label} · ${formatMoney(entry.charges)}` }))

const chargeSchema = z.object({
  department: z.string().min(1, 'Choose a department.'),
  description: z.string().trim().min(2, 'Describe the charge.').max(80, 'Keep it under 80 characters.'),
  amount: decimalNumber('Enter the amount as a number.').refine((value) => toNumber(value) > 0, 'Enter an amount above zero.'),
  bill: z.string(),
})
type ChargeValues = z.infer<typeof chargeSchema>

function AddCharge({ bill, open, onOpenChange }: { bill: GuestBillView; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { unitId } = useUnit()
  const queryClient = useQueryClient()
  // One id for this form: a second tap, or a retry after a dropped connection, is the same charge.
  const [clientRequestId] = useState(() => crypto.randomUUID())
  const form = useForm<ChargeValues>({ resolver: zodResolver(chargeSchema), defaultValues: { department: bill.chargeableDepartments[0]?.value ?? '', description: '', amount: '', bill: '1' } })
  const errors = form.formState.errors
  const [department, target] = useWatch({ control: form.control, name: ['department', 'bill'] })
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Add charge"
      description="The charge goes on the guest bill with today's date. Nothing is invoiced or paid by adding it."
      submitLabel="Add charge"
      form={form}
      onSubmit={async (values) => {
        const amount = toNumber(values.amount)
        await addBillCharge(unitId, bill.reservation.id, { clientRequestId, department: values.department, description: values.description, amount, bill: values.bill === '2' ? 2 : 1 })
        // The bill, and wherever else the stay's charges show.
        await queryClient.invalidateQueries({ queryKey: ['unit', unitId] })
        toast.success(`${formatMoney(amount)} added to the bill of ${bill.reservation.guestName}`)
      }}
    >
      <SelectField label="Department" value={department} onChange={(value) => form.setValue('department', value)} options={bill.chargeableDepartments} error={errors.department?.message} />
      <Field label="Description" error={errors.description?.message}>
        {(control) => <Input {...control} autoComplete="off" className="max-md:h-11" {...form.register('description')} />}
      </Field>
      <Field label="Amount, EUR" error={errors.amount?.message} hint="What the guest pays, with VAT. The tax it carries is the department's.">
        {(control) => <Input {...control} inputMode="decimal" className="max-md:h-11" {...form.register('amount')} />}
      </Field>
      {bill.bills.length > 1 ? <SelectField label="On" value={target} onChange={(value) => form.setValue('bill', value)} options={billOptions(bill)} /> : null}
    </FormDialog>
  )
}

const removeSchema = z.object({ reason: z.string().trim().min(3, 'Say why the charge comes off.').max(200, 'Keep it under 200 characters.') })

/** Take a charge off the bill. Not in the original: see the note at the top of this file. */
function RemoveCharge({ bill, line, onClose }: { bill: GuestBillView; line: Line; onClose: () => void }) {
  const { unitId } = useUnit()
  const queryClient = useQueryClient()
  const form = useForm<z.infer<typeof removeSchema>>({ resolver: zodResolver(removeSchema), defaultValues: { reason: '' } })
  return (
    <FormDialog
      open
      onOpenChange={(next) => (next ? undefined : onClose())}
      title="Take this charge off the bill"
      description={`${line.department} · ${line.description} · ${formatMoney(line.amount)}, ${formatDate(line.date)}. The charge stays on the bill, crossed out, with a line that cancels it.`}
      submitLabel="Take off the bill"
      form={form}
      onSubmit={async (values) => {
        if (!line.chargeId) return
        await removeBillCharge(unitId, bill.reservation.id, line.chargeId, values.reason)
        await queryClient.invalidateQueries({ queryKey: ['unit', unitId] })
        toast.success(`${formatMoney(line.amount)} taken off the bill of ${bill.reservation.guestName}`)
      }}
    >
      <Field label="Reason" error={form.formState.errors.reason?.message} hint="Entered twice, the wrong room, a complaint: it is shown on the bill.">
        {(control) => <Textarea {...control} rows={2} {...form.register('reason')} />}
      </Field>
    </FormDialog>
  )
}

/** Split bill: tick the charges that go on the second bill. Each bill then has its own total and, when it is paid, its own invoice. */
function SplitBill({ bill, onClose }: { bill: GuestBillView; onClose: () => void }) {
  const { unitId } = useUnit()
  const queryClient = useQueryClient()
  // A line that took a charge off goes where its charge goes; only what can be moved is listed.
  const lines = bill.lines.filter((line) => line.movable)
  const [second, setSecond] = useState(() => new Set(lines.filter((line) => line.bill === 2).map((line) => line.id)))
  const save = useMutation({
    mutationFn: async () => {
      const toSecond = lines.filter((line) => second.has(line.id) && line.bill !== 2).map((line) => line.id)
      const toFirst = lines.filter((line) => !second.has(line.id) && line.bill === 2).map((line) => line.id)
      if (toSecond.length > 0) await moveBillLines(unitId, bill.reservation.id, toSecond, 2)
      if (toFirst.length > 0) await moveBillLines(unitId, bill.reservation.id, toFirst, 1)
      await queryClient.invalidateQueries({ queryKey: ['unit', unitId] })
      return toSecond.length + toFirst.length
    },
    onSuccess: (moved) => {
      toast.success(moved > 0 ? `${countOf(moved, 'charge')} moved` : 'The bill is unchanged')
      onClose()
    },
    onError: (error) => toast.error(actionMessage(error)),
  })
  // A line that took a charge off counts on the bill its charge is ticked for.
  const total = (wanted: BillNumber) => bill.lines.filter((line) => (second.has(line.followsId ?? line.id) ? 2 : 1) === wanted).reduce((sum, line) => sum + line.amount, 0)
  const toggle = (id: string, on: boolean) => {
    const next = new Set(second)
    if (on) next.add(id)
    else next.delete(id)
    setSecond(next)
  }

  return (
    <Dialog open onOpenChange={(next) => (next || save.isPending ? undefined : onClose())}>
      <DialogContent data-slot="split-bill" className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Split bill</DialogTitle>
          <DialogDescription>Tick the charges that go on Bill B, for a company or a second guest. The rest stay on Bill A.</DialogDescription>
        </DialogHeader>
        <ul className="divide-y divide-border rounded-md border border-border">
          {lines.map((line) => (
            <li key={line.id}>
              <label className="flex cursor-pointer items-center gap-3 px-3 py-2 max-md:min-h-11">
                <Checkbox checked={second.has(line.id)} onCheckedChange={(value) => toggle(line.id, value === true)} aria-label={`${line.description}, ${formatDate(line.date)}, on Bill B`} />
                <span className="min-w-0 flex-1">
                  <span className={`block truncate text-base ${line.struck ? 'text-muted-foreground line-through' : 'text-foreground'}`}>{line.description}</span>
                  <span className="block text-sm text-muted-foreground">{`${formatDayMonth(line.date)} · ${line.department}`}</span>
                </span>
                <span className="shrink-0 text-base text-foreground">{formatMoney(line.amount)}</span>
              </label>
            </li>
          ))}
        </ul>
        <p className="text-sm text-muted-foreground">{`Bill A ${formatMoney(total(1))} · Bill B ${formatMoney(total(2))}`}</p>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={save.isPending} className="max-md:h-11">
            Cancel
          </Button>
          <Button onClick={() => save.mutate()} disabled={save.isPending} className="max-md:h-11">
            Save split
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

const percent = (value: number) => `${value}%`

/**
 * The bill as it stands, to show a guest who asks what they owe. It is not an
 * invoice and says so in the words the law gives for such a document
 * (Zakon o fiskalizaciji, čl. 29): nothing is numbered, issued or sent to the
 * tax authority here.
 */
function BillPreview({ bill, onClose }: { bill: GuestBillView; onClose: () => void }) {
  const { unitName } = useUnit()
  const [shown, setShown] = useState<BillNumber>(1)
  const reservation = bill.reservation
  const lines = bill.lines.filter((line) => line.bill === shown)
  const totals = bill.bills.find((entry) => entry.bill === shown) ?? bill.bills[0]
  return (
    <Dialog open onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent data-slot="bill-preview" className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Bill preview</DialogTitle>
          <DialogDescription>What the stay comes to so far. Nothing is issued, numbered or sent to the tax authority.</DialogDescription>
        </DialogHeader>
        <p data-slot="not-fiscal" className="rounded-md border border-warn bg-warn-soft px-3 py-2 text-center text-base font-semibold text-foreground">
          {NOT_FISCAL}
          <span className="block text-sm font-normal">{NOT_FISCAL_EN}</span>
        </p>
        {bill.bills.length > 1 ? (
          <div className="flex flex-wrap gap-2" role="group" aria-label="Bill shown">
            {bill.bills.map((entry) => (
              <Button key={entry.bill} variant={entry.bill === shown ? 'default' : 'outline'} size="sm" onClick={() => setShown(entry.bill)} aria-pressed={entry.bill === shown} className="max-md:h-11">
                {entry.label}
              </Button>
            ))}
          </div>
        ) : null}
        <div className="space-y-4 rounded-md border border-border bg-surface p-4">
          <div className="flex flex-wrap justify-between gap-4">
            <div>
              <p className="text-base font-semibold text-foreground">{unitName}</p>
            </div>
            <div className="sm:text-right">
              <p className="text-base font-semibold text-foreground">{reservation.guestName}</p>
              <p className="text-sm text-muted-foreground">{`${reservation.code}${bill.bills.length > 1 ? ` · ${totals.label}` : ''}`}</p>
              <p className="text-sm text-muted-foreground">{`${formatDate(reservation.arrival)} to ${formatDate(reservation.departure)} · ${guestsOf(reservation)}`}</p>
            </div>
          </div>
          <table className="w-full text-sm">
            <caption className="sr-only">Charges on the bill</caption>
            <thead>
              <tr className="border-b border-border text-left text-muted-foreground">
                <th scope="col" className="py-1.5 pr-2 font-medium">Date</th>
                <th scope="col" className="py-1.5 pr-2 font-medium">Charge</th>
                <th scope="col" className="py-1.5 text-right font-medium">Amount</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((line) => (
                <tr key={line.id} className="border-b border-border">
                  <td className="py-1.5 pr-2 whitespace-nowrap text-muted-foreground">{formatDayMonth(line.date)}</td>
                  <td className="py-1.5 pr-2 text-foreground">{line.description}</td>
                  <td className="py-1.5 text-right whitespace-nowrap text-foreground">{formatMoney(line.amount)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row" colSpan={2} className="py-1.5 pr-2 text-right font-medium text-foreground">Total</th>
                <td data-slot="bill-total" className="py-1.5 text-right font-semibold text-foreground">{formatMoney(totals.charges)}</td>
              </tr>
              {totals.taxes.map((tax) => (
                <tr key={`${tax.vatPct}:${tax.consumptionTaxPct}`}>
                  <th scope="row" colSpan={2} className="py-1 pr-2 text-right font-normal text-muted-foreground">
                    {`Of ${formatMoney(tax.gross)}: VAT ${percent(tax.vatPct)}${tax.consumptionTaxPct > 0 ? ` and consumption tax ${percent(tax.consumptionTaxPct)}` : ''}`}
                  </th>
                  <td className="py-1 text-right text-muted-foreground">{formatMoney(tax.vat + tax.consumptionTax)}</td>
                </tr>
              ))}
              {totals.touristTax > 0 ? (
                <tr>
                  <th scope="row" colSpan={2} className="py-1 pr-2 text-right font-normal text-muted-foreground">Of which tourist tax, no VAT</th>
                  <td className="py-1 text-right text-muted-foreground">{formatMoney(totals.touristTax)}</td>
                </tr>
              ) : null}
            </tfoot>
          </table>
          <p className="text-sm text-muted-foreground">Amounts are in EUR, with VAT. Tourist tax is charged per adult per night; children are not charged.</p>
        </div>
        <DialogFooter>
          <Button onClick={onClose} className="max-md:h-11">
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
