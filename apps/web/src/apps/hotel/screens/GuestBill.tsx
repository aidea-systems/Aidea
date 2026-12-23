import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { startOfDay } from 'date-fns'
import { ArrowLeft, FileText, Plus, Printer, Split } from 'lucide-react'
import { useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { Link, useParams } from 'react-router'
import { toast } from 'sonner'
import { z } from 'zod'

import { demoNow, formatDate, formatDateTime, formatDayMonth, formatMoney } from '@/core/format'
import { DataTable, ErrorState, KpiCard, PageHeader, SkeletonRows, StatusChip, type DataTableColumn } from '@/design/patterns'
import { Button } from '@/design/ui/button'
import { Checkbox } from '@/design/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/design/ui/dialog'
import { Input } from '@/design/ui/input'
import { Textarea } from '@/design/ui/textarea'
import { addBillCharge, cancelStayInvoice, getBillToPay, getGuestBill, getStayInvoice, moveBillLines, removeBillCharge, type BillNumber, type GuestBillView, type StayInvoiceView, type StayPaymentView } from '@/data/repositories'
import { BarList, Field, FormDialog, Panel, PrintSheet, SelectField, actionMessage, countOf, decimalNumber, define, loadError, statusOf, toNumber, useUnit } from '@/modules/shared'

import { useDeskLogIn } from '../components/DeskOperator'
import { BillPaper, InvoicePaper, type PaperStay } from '../components/Paper'
import { TakePayment } from '../components/TakePayment'
import { NOT_FISCAL, NOT_FISCAL_EN, PAYMENT_METHOD, PAYMENT_NOTE, RESERVATION_STATUS, guestsOf } from '../lib/labels'

const SOURCE = 'Guest bill: room nights and tourist tax worked out from the stay, extras entered here, payments taken at the reception\'s register'
type Line = GuestBillView['lines'][number]

/**
 * Guest bill (spec 8.4): charges by date and department, add a charge, split
 * the bill, take a payment and preview the bill.
 *
 * Three things differ from the original.
 *
 * A payment is not a plain entry. It is an invoice: a receipt of the till,
 * issued at the reception's register (ADR 0025; see TakePayment). A bill is
 * paid whole, so there are no deposits and no part payments, and its balance
 * is all of it or nothing. A paid bill opens as its invoice, and no longer
 * changes, unless the invoice is cancelled: that is a button the original
 * does not have, added with the user's say. The till takes the invoice back
 * with a second receipt and the bill is open again.
 *
 * Every amount has its VAT in it and says so; the original reads "net of
 * VAT".
 *
 * A charge added by hand can be taken off again, with a reason, until its
 * bill is paid. The original has no way to correct a wrong charge; here a
 * line is never changed or deleted, so a second line cancels it and both
 * stay on the bill. And a charge can be added after the guest has left, onto
 * a bill that is still open: what was found in the minibar afterwards.
 */
export function GuestBill() {
  const { reservationId = '' } = useParams()
  const { unitId, unitName, linkTo, may } = useUnit()
  const [dialog, setDialog] = useState<'charge' | 'payment' | 'split' | 'preview' | null>(null)
  const [removing, setRemoving] = useState<Line | null>(null)
  const [invoice, setInvoice] = useState<StayPaymentView | null>(null)
  const query = useQuery({ queryKey: ['unit', unitId, 'guest-bill', reservationId], queryFn: () => getGuestBill(unitId, reservationId), retry: false })
  const bill = query.data
  const reservation = bill?.reservation
  const canEdit = may('edit', 'reservations')
  const correctable = reservation?.status === 'in-house' || reservation?.status === 'checked-out'
  // A guest who leaves before tonight does not pay it: the payment form says what they pay.
  const tonight = reservation?.status === 'in-house' && startOfDay(demoNow()).getTime() < reservation.departure.getTime()
  const closed = reservation?.status === 'cancelled' || reservation?.status === 'no-show'
  const split = (bill?.bills.length ?? 0) > 1
  const back = linkTo('reservations', reservation ? { record: reservation.id } : undefined)
  const kpi = { status: statusOf(query), error: { title: 'The bill could not be shown', message: query.error instanceof Error ? actionMessage(query.error) : 'The reservation may belong to another property.', onRetry: () => void query.refetch() } }
  const invoicedBills = new Set((bill?.bills ?? []).filter((entry) => entry.invoiced).map((entry) => entry.bill))
  // While the guest is in the house, and afterwards onto a bill that has no invoice.
  const canCharge = canEdit && correctable && (bill?.chargeableDepartments.length ?? 0) > 0 && invoicedBills.size < 2
  const standing = (bill?.payments ?? []).filter((payment) => !payment.cancelled)
  // A bill is paid when the stay ends: by the guest in the house, who leaves with it, or afterwards.
  const canPay = canEdit && correctable && (bill?.balance ?? 0) > 0.004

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
                // Once a bill is paid nothing moves to it or from it.
                ...(canEdit && !closed && bill.lines.length > 0 && invoicedBills.size === 0 ? [{ label: 'Split bill', icon: Split, onSelect: () => setDialog('split') }] : []),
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
          definition={define('Everything on the bill of this stay: room nights, tourist tax and extras.', SOURCE, undefined, 'With VAT. Tourist tax is on the bill but is not revenue of the hotel.')}
          footer={
            bill && reservation ? (
              <p className="text-sm text-muted-foreground">{`${countOf(bill.nights, 'night')} charged${tonight ? ', tonight included' : ''} · ${guestsOf(reservation)}${bill.touristTax > 0 ? ` · ${formatMoney(bill.touristTax)} tourist tax` : ''}`}</p>
            ) : undefined
          }
        />
        <KpiCard
          label="Paid"
          value={bill ? formatMoney(bill.paid) : undefined}
          {...kpi}
          definition={define('What the invoices of this stay come to. Each payment is an invoice issued at the reception\'s register.', SOURCE, undefined, 'Card and cash. A bill is paid whole.')}
          footer={
            bill ? (
              <p className="text-sm text-muted-foreground">{`${countOf(standing.length, 'invoice')}${bill.payments.length > standing.length ? ` · ${bill.payments.length - standing.length} cancelled` : ''}`}</p>
            ) : undefined
          }
        />
        <KpiCard
          label="Balance"
          value={bill ? formatMoney(bill.balance) : undefined}
          {...kpi}
          definition={define('What is on the bills that have no invoice yet. It is paid when the stay ends; a guest can leave without paying only for a reason that is kept.', SOURCE, undefined, 'With VAT.')}
          footer={bill ? bill.balance > 0.004 ? <StatusChip tone="warn" label="Open" /> : standing.length > 0 ? <StatusChip tone="good" label="Settled" /> : <StatusChip tone="neutral" label="Nothing to pay" /> : undefined}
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
            onRowClick={canEdit && correctable ? (line) => (line.chargeId && !invoicedBills.has(line.bill) ? setRemoving(line) : undefined) : undefined}
            status={statusOf(query)}
            error={loadError('The charges', query)}
            empty={{ title: 'No charges yet', description: 'A room night and its tourist tax appear with each night of the stay, from check-in. Extras are added here.' }}
            className="rounded-none border-0"
          />
        </Panel>

        <div className="min-w-0 space-y-4">
          <Panel
            title="Payments"
            description={PAYMENT_NOTE}
            status={statusOf(query) ?? (bill?.payments.length === 0 ? 'empty' : undefined)}
            empty={{ title: 'No payment taken', description: 'The invoice appears here once the bill is paid, at check-out or afterwards.' }}
            error={loadError('The payments', query)}
            aside={
              canPay ? (
                <Button variant="outline" size="sm" onClick={() => setDialog('payment')} className="max-md:h-11">
                  Take payment
                </Button>
              ) : undefined
            }
          >
            <ul className="divide-y divide-border">
              {(bill?.payments ?? []).map((payment) => (
                <li key={payment.id}>
                  <button type="button" onClick={() => setInvoice(payment)} className="flex w-full items-center justify-between gap-3 py-2 text-left hover:bg-muted/50 max-md:min-h-11">
                    <span className="min-w-0">
                      <span className={`block truncate text-base font-medium ${payment.cancelled ? 'text-muted-foreground line-through' : 'text-foreground'}`}>{`${PAYMENT_METHOD[payment.method]} · invoice ${payment.receiptNumber}${split ? ` · ${payment.bill === 2 ? 'Bill B' : 'Bill A'}` : ''}`}</span>
                      <span className="block text-sm text-muted-foreground">{payment.cancelled ? `Cancelled by ${payment.cancelled.receiptNumber}, ${formatDateTime(payment.cancelled.at)}` : formatDateTime(payment.at)}</span>
                    </span>
                    <span className={`shrink-0 text-base ${payment.cancelled ? 'text-muted-foreground line-through' : 'text-foreground'}`}>{formatMoney(payment.amount)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </Panel>

          {split && bill ? (
            <Panel title="Split bill" description="Each bill with its own balance">
              <ul className="divide-y divide-border">
                {bill.bills.map((entry) => (
                  <li key={entry.bill} className="flex items-center justify-between gap-3 py-2">
                    <span className="min-w-0">
                      <span className="block text-base font-medium text-foreground">{entry.label}</span>
                      <span className="block text-sm text-muted-foreground">{`${formatMoney(entry.charges)} charged · ${formatMoney(entry.paid)} paid${entry.touristTax > 0 ? ` · ${formatMoney(entry.touristTax)} tourist tax` : ''}`}</span>
                    </span>
                    <span className="shrink-0 text-base text-foreground">{formatMoney(entry.balance)}</span>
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
      {bill && canPay && dialog === 'payment' ? <PayBill reservation={bill.reservation} onClose={() => setDialog(null)} /> : null}
      {invoice && reservation ? (
        <InvoiceDialog
          key={invoice.id}
          payment={invoice}
          reservationId={reservation.id}
          stay={{ guestName: reservation.guestName, code: reservation.code, roomNumber: reservation.roomNumber, arrival: reservation.arrival, departure: reservation.departure }}
          canCancel={canEdit}
          onClose={() => setInvoice(null)}
        />
      ) : null}
    </div>
  )
}

/**
 * Take the payment of a bill from its page: at check-out for a guest in the house, or afterwards for a stay
 * that left with the bill open. It reads the bill for itself: the page counts tonight, a payment does not.
 */
function PayBill({ reservation, onClose }: { reservation: GuestBillView['reservation']; onClose: () => void }) {
  const { unitId } = useUnit()
  // Under a name of its own, so that the payment's own write does not empty the dialog.
  const toPay = useQuery({ queryKey: ['bill-to-pay', unitId, reservation.id], queryFn: () => getBillToPay(unitId, reservation.id), retry: false, gcTime: 0 })
  const inHouse = reservation.status === 'in-house'
  return (
    <Dialog open onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent data-slot="pay-bill" className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Take payment</DialogTitle>
          <DialogDescription>
            {inHouse
              ? `A bill is paid when the stay ends: taking the payment checks ${reservation.guestName} out, and the nights on the invoice are the nights stayed.`
              : `${reservation.guestName} has left. The invoice is issued now, for what is on the bill.`}
          </DialogDescription>
        </DialogHeader>
        {toPay.isError ? <ErrorState title="The bill could not be read" message={actionMessage(toPay.error)} onRetry={() => void toPay.refetch()} /> : null}
        {toPay.isPending ? <SkeletonRows rows={3} /> : null}
        {toPay.data ? (
          <TakePayment
            bill={toPay.data}
            onPaid={(done) => {
              toast.success(`Invoice ${done.payment.receiptNumber} issued for ${formatMoney(done.payment.amount)}${inHouse ? `. ${reservation.guestName} is checked out` : ''}`)
              onClose()
            }}
          />
        ) : null}
        <DialogFooter>
          <Button variant="outline" onClick={onClose} className="max-md:h-11">
            Cancel
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

const cancelSchema = z.object({ reason: z.string().trim().min(3, 'Say why the invoice is cancelled.').max(500, 'Keep it under 500 characters.') })

/**
 * An invoice of the stay: the receipt of the till a bill was paid with, read
 * from the till. A receipt no tax authority has seen says so, in the words
 * the server gives for it.
 *
 * "Cancel invoice" is not in the original, which has no invoices. Nothing is
 * edited: the till issues a second receipt that takes this one back, in the
 * name of whoever is at the desk, and the bill is open again.
 *
 * "Print" is not in the original either, which prints nothing: the invoice
 * as the till holds it, on an A4 page through the browser's own print
 * dialog (`components/Paper.tsx`; ADR 0022, "Printing a receipt"). An
 * invoice that was cancelled offers the receipt that took it back as well.
 * Printing reads; it issues, numbers and changes nothing.
 */
function InvoiceDialog({ payment, reservationId, stay, canCancel, onClose }: { payment: StayPaymentView; reservationId: string; stay: PaperStay; canCancel: boolean; onClose: () => void }) {
  const { unitId, unitName } = useUnit()
  const guestName = stay.guestName
  const queryClient = useQueryClient()
  // What is being printed. A new `run` mounts a new sheet, so the same page can be printed again.
  const [paper, setPaper] = useState<{ run: number; invoice: StayInvoiceView } | null>(null)
  const print = (document: StayInvoiceView) => setPaper((previous) => ({ run: (previous?.run ?? 0) + 1, invoice: document }))
  // The receipt that took the invoice back is read when its page is asked for.
  const printCancellation = useMutation({
    mutationFn: () => getStayInvoice(unitId, payment.cancelled?.receiptId ?? ''),
    onSuccess: print,
    onError: (error) => toast.error(actionMessage(error)),
  })
  const query = useQuery({ queryKey: ['unit', unitId, 'stay-invoice', payment.receiptId], queryFn: () => getStayInvoice(unitId, payment.receiptId), retry: false })
  const invoice = query.data
  const [cancelling, setCancelling] = useState(false)
  // One id for this cancellation: a second tap, or a retry after a dropped connection, cancels once.
  const [clientRequestId] = useState(() => crypto.randomUUID())
  const form = useForm<z.infer<typeof cancelSchema>>({ resolver: zodResolver(cancelSchema), defaultValues: { reason: '' } })
  const cancel = useMutation({
    mutationFn: async (reason: string) => {
      await desk.ensure()
      const done = await cancelStayInvoice(unitId, reservationId, payment.id, { clientRequestId, reason })
      await queryClient.invalidateQueries({ queryKey: ['unit', unitId] })
      return done
    },
    onSuccess: (done) => {
      toast.success(`Invoice ${payment.receiptNumber} cancelled by receipt ${done.payment.cancelled?.receiptNumber ?? ''}. The bill is open again.`)
      onClose()
    },
    onError: (error) => {
      desk.clearPin()
      toast.error(actionMessage(error))
    },
  })
  const desk = useDeskLogIn({ verb: 'Cancelled', busy: cancel.isPending })
  const busy = cancel.isPending

  return (
    <Dialog open onOpenChange={(next) => (next || busy ? undefined : onClose())}>
      <DialogContent data-slot="stay-invoice" className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{`Invoice ${payment.receiptNumber}`}</DialogTitle>
          <DialogDescription>{`${PAYMENT_METHOD[payment.method]} · ${formatDateTime(payment.at)} · ${guestName}`}</DialogDescription>
        </DialogHeader>
        {query.isError ? (
          <p role="alert" className="text-sm text-bad">
            The invoice could not be read from the till. It was issued: its number and amount are on the bill.
          </p>
        ) : null}
        {payment.cancelled ? (
          <p data-slot="invoice-cancelled" className="rounded-md border border-border bg-muted px-3 py-2 text-sm text-foreground">
            <span className="font-semibold">{`Cancelled by receipt ${payment.cancelled.receiptNumber}, ${formatDateTime(payment.cancelled.at)}.`}</span>
            {` ${payment.cancelled.reason}`}
          </p>
        ) : null}
        {invoice?.notice ? (
          <p data-slot="not-fiscal" className="rounded-md border border-warn bg-warn-soft px-3 py-2 text-center text-base font-semibold text-foreground">
            {invoice.notice}
            <span className="block text-sm font-normal">{NOT_FISCAL_EN}</span>
          </p>
        ) : null}
        {invoice ? (
          <div className="space-y-4 rounded-md border border-border bg-surface p-4">
            <div className="flex flex-wrap justify-between gap-4">
              <p className="text-base font-semibold text-foreground">{unitName}</p>
              <div className="sm:text-right">
                <p className="text-base font-semibold text-foreground">{`Račun ${invoice.receiptNumber}`}</p>
                <p className="text-sm text-muted-foreground">{`${formatDateTime(invoice.issuedAt)} · issued by ${invoice.operatorName}`}</p>
              </div>
            </div>
            {invoice.buyer ? (
              <p data-slot="invoice-buyer" className="text-sm text-foreground">
                <span className="text-muted-foreground">Invoice to </span>
                <span className="font-semibold">{invoice.buyer.name}</span>
                {`, ${invoice.buyer.address} · OIB ${invoice.buyer.oib}`}
              </p>
            ) : null}
            <table className="w-full text-sm">
              <caption className="sr-only">Lines of the invoice</caption>
              <thead>
                <tr className="border-b border-border text-left text-muted-foreground">
                  <th scope="col" className="py-1.5 pr-2 font-medium">Line</th>
                  <th scope="col" className="py-1.5 pr-2 text-right font-medium">Quantity</th>
                  <th scope="col" className="py-1.5 pr-2 text-right font-medium">Price</th>
                  <th scope="col" className="py-1.5 text-right font-medium">Amount</th>
                </tr>
              </thead>
              <tbody>
                {invoice.lines.map((line) => (
                  <tr key={line.id} className="border-b border-border">
                    <td className="py-1.5 pr-2 text-foreground">{line.description}</td>
                    <td className="py-1.5 pr-2 text-right text-muted-foreground">{line.quantity}</td>
                    <td className="py-1.5 pr-2 text-right whitespace-nowrap text-muted-foreground">{formatMoney(line.unitPrice)}</td>
                    <td className="py-1.5 text-right whitespace-nowrap text-foreground">{formatMoney(line.amount)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row" colSpan={3} className="py-1.5 pr-2 text-right font-medium text-foreground">Total</th>
                  <td data-slot="invoice-total" className="py-1.5 text-right font-semibold text-foreground">{formatMoney(invoice.total)}</td>
                </tr>
                {invoice.taxes.map((tax) => (
                  <tr key={`${tax.vatPct}:${tax.consumptionTaxPct}`}>
                    <th scope="row" colSpan={3} className="py-1 pr-2 text-right font-normal text-muted-foreground">
                      {`Of ${formatMoney(tax.gross)}: VAT ${percent(tax.vatPct)}${tax.consumptionTaxPct > 0 ? ` and consumption tax ${percent(tax.consumptionTaxPct)}` : ''}`}
                    </th>
                    <td className="py-1 text-right text-muted-foreground">{formatMoney(tax.vat + tax.consumptionTax)}</td>
                  </tr>
                ))}
                {invoice.touristTax > 0 ? (
                  <tr>
                    <th scope="row" colSpan={3} className="py-1 pr-2 text-right font-normal text-muted-foreground">Of which tourist tax, no VAT</th>
                    <td className="py-1 text-right text-muted-foreground">{formatMoney(invoice.touristTax)}</td>
                  </tr>
                ) : null}
              </tfoot>
            </table>
            <p className="text-sm text-muted-foreground">
              {invoice.jir ? `JIR ${invoice.jir}` : 'Not yet confirmed by the tax authority: it is sent again.'}
              {invoice.zki ? ` · ZKI ${invoice.zki}` : ''}
            </p>
          </div>
        ) : null}

        {cancelling ? (
          <form id="cancel-invoice" data-slot="cancel-invoice" className="grid gap-3" onSubmit={(event) => void form.handleSubmit((values) => cancel.mutate(values.reason))(event)}>
            <Field label="Why is the invoice cancelled?" error={form.formState.errors.reason?.message} hint="It is printed on the receipt that takes the invoice back. Paid by card and rung up as cash, a wrong charge, the wrong guest.">
              {(control) => <Textarea {...control} rows={2} {...form.register('reason')} />}
            </Field>
            {desk.fields}
            <p className="text-sm text-muted-foreground">
              {`The till issues a second receipt for ${formatMoney(-payment.amount)}, at the register that issued this one, which must have its shift open. The bill is then open again: correct it and take the payment anew. ${payment.method === 'cash' ? 'Give the cash back from the drawer.' : 'Refund the card on the terminal.'} ${guestName} stays checked out.`}
            </p>
          </form>
        ) : null}

        <DialogFooter>
          {canCancel && !payment.cancelled && !cancelling ? (
            <Button variant="ghost" onClick={() => setCancelling(true)} className="max-md:h-11 sm:mr-auto">
              Cancel invoice
            </Button>
          ) : null}
          {cancelling ? (
            <>
              <Button variant="outline" onClick={() => setCancelling(false)} disabled={busy} className="max-md:h-11">
                Keep the invoice
              </Button>
              <Button type="submit" form="cancel-invoice" variant="destructive" disabled={busy || !desk.ready} className="max-md:h-11">
                {`Cancel invoice ${payment.receiptNumber}`}
              </Button>
            </>
          ) : (
            <>
              {payment.cancelled ? (
                <Button variant="outline" onClick={() => printCancellation.mutate()} disabled={printCancellation.isPending} className="max-md:h-11">
                  <Printer aria-hidden />
                  Print cancellation
                </Button>
              ) : null}
              {invoice ? (
                <Button variant="outline" onClick={() => print(invoice)} className="max-md:h-11">
                  <Printer aria-hidden />
                  Print
                </Button>
              ) : null}
              <Button onClick={onClose} className="max-md:h-11">
                Close
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
      {paper ? (
        <PrintSheet key={paper.run} onDone={() => setPaper(null)}>
          <InvoicePaper invoice={paper.invoice} stay={stay} />
        </PrintSheet>
      ) : null}
    </Dialog>
  )
}

/**
 * Where a charge can go: a bill that has no invoice. When Bill A is paid and
 * the bill was never split, that is a Bill B that begins with this charge.
 */
function billOptions(bill: GuestBillView): { value: string; label: string }[] {
  const open = bill.bills.filter((entry) => !entry.invoiced).map((entry) => ({ value: String(entry.bill), label: `${entry.label} · ${formatMoney(entry.balance)} open` }))
  return open.length === 0 && bill.bills.length === 1 ? [{ value: '2', label: 'Bill B · new' }] : open
}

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
  const targets = billOptions(bill)
  const left = bill.reservation.status === 'checked-out'
  const form = useForm<ChargeValues>({ resolver: zodResolver(chargeSchema), defaultValues: { department: bill.chargeableDepartments[0]?.value ?? '', description: '', amount: '', bill: targets[0]?.value ?? '1' } })
  const errors = form.formState.errors
  const [department, target] = useWatch({ control: form.control, name: ['department', 'bill'] })
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Add charge"
      description={
        left
          ? `${bill.reservation.guestName} has left. The charge goes on ${targets[0]?.value === '2' && targets.length === 1 ? 'Bill B, because Bill A is paid' : 'the bill'} with today's date, and the stay is listed under Unpaid until it is invoiced.`
          : "The charge goes on the guest bill with today's date and raises the balance. It is invoiced when the bill is paid."
      }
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
      {targets.length > 1 ? <SelectField label="On" value={target} onChange={(value) => form.setValue('bill', value)} options={targets} /> : null}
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
  // Not in the original: the preview on paper, for a guest who asks what they owe. A new `run` mounts a new sheet.
  const [paper, setPaper] = useState<{ run: number; bill: BillNumber } | null>(null)
  const reservation = bill.reservation
  const lines = bill.lines.filter((line) => line.bill === shown)
  const totals = bill.bills.find((entry) => entry.bill === shown) ?? bill.bills[0]
  return (
    <Dialog open onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent data-slot="bill-preview" className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Bill preview</DialogTitle>
          <DialogDescription>What the stay comes to so far. The preview is not an invoice: a bill gets its invoice when it is paid.</DialogDescription>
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
          <Button
            variant="outline"
            onClick={() => setPaper((previous) => ({ run: (previous?.run ?? 0) + 1, bill: shown }))}
            className="max-md:h-11"
          >
            <Printer aria-hidden />
            Print
          </Button>
          <Button onClick={onClose} className="max-md:h-11">
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
      {paper ? (
        <PrintSheet key={paper.run} onDone={() => setPaper(null)}>
          <BillPaper bill={bill} shown={paper.bill} hotelName={unitName} at={demoNow()} />
        </PrintSheet>
      ) : null}
    </Dialog>
  )
}
